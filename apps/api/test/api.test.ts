import { beforeEach, describe, expect, it } from "vitest";
import { Client, Device, loginAs, makeEnv, verifyCertificate, ShimDB, MIGRATION_DOWN, MIGRATION_UP } from "./helpers";
import type { Env } from "../src/env";
import { encodeActivationRequest } from "../src/services/activation";

let env: Awaited<ReturnType<typeof makeEnv>>;
let root: Client;
const SMI = "smartmanager-installments", WSS = "com.smartmanager.whatsappshoot.lifetime";

async function product(id: string, extra: Record<string, unknown> = {}) {
  const r = await root.call("POST", "/api/admin/products", { id, name: id, app_type: "android", offline_support: true, ...extra });
  expect(r.status).toBe(201); return r.data;
}
async function issue(productId: string, extra: Record<string, unknown> = {}) {
  const r = await root.call("POST", "/api/admin/licenses", { product_id: productId, ...extra });
  expect(r.status).toBe(201); return r.data as { license: any; key: string };
}
const api = () => new Client(env, "5.5.5.5"); // anonymous app client

beforeEach(async () => {
  env = await makeEnv();
  root = await loginAs(env, "super_admin");
  await product(SMI); await product(WSS);
});

describe("database migration", () => {
  it("applies and fully reverses (down leaves no tables)", () => {
    const db = new ShimDB();
    db.raw.exec(MIGRATION_UP);
    const tables = () => (db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map((r) => r.name);
    expect(tables()).toEqual(expect.arrayContaining(["licenses", "devices", "products", "audit_log", "migration_batches"]));
    db.raw.exec(MIGRATION_DOWN);
    expect(tables()).toEqual([]);
  });
  it("DB-level rule: a lifetime license cannot carry an expiry", () => {
    const db = new ShimDB(); db.raw.exec(MIGRATION_UP);
    db.raw.exec("INSERT INTO products (id,name,app_type,created_at) VALUES ('p','p','android','x')");
    expect(() => db.raw.exec(`INSERT INTO licenses (id,key_hash,key_hint,key_enc,product_id,license_type,issued_at,expires_at,created_at,updated_at)
      VALUES ('l','h','1234','e','p','lifetime','x','2030-01-01','x','x')`)).toThrow();
  });
});

describe("products", () => {
  it("super admin creates a product without code changes; id is immutable; duplicate refused", async () => {
    const r = await product("smartmanager-new-app", { code: "SMN", domain: "new.smartmanager.me" });
    expect(r.code).toBe("SMN");
    expect((await root.call("POST", "/api/admin/products", { id: "smartmanager-new-app", name: "x", app_type: "web" })).status).toBe(409);
    expect((await root.call("PATCH", "/api/admin/products/smartmanager-new-app", { id: "hijack" })).status).toBe(400);
    expect((await root.call("PATCH", "/api/admin/products/smartmanager-new-app", { status: "inactive" })).data.status).toBe("inactive");
  });
  it("inactive product cannot issue licenses", async () => {
    await root.call("PATCH", `/api/admin/products/${SMI}`, { status: "inactive" });
    expect((await root.call("POST", "/api/admin/licenses", { product_id: SMI })).status).toBe(409);
  });
});

describe("license generation", () => {
  it("generates keys that are not stored in clear and not shown in views", async () => {
    const { license, key } = await issue(SMI);
    expect(key).toMatch(/^SMH-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    expect(JSON.stringify(license)).not.toContain(key);
    const row = env._db.raw.prepare("SELECT * FROM licenses").get() as any;
    expect(JSON.stringify(row)).not.toContain(key);
    expect(license.key_hint).toBe("••••" + key.slice(-4));
    const list = await root.call("GET", "/api/admin/licenses");
    expect(JSON.stringify(list.data)).not.toContain(key);
  });
  it("lifetime has no expiry and refuses one; monthly/annual/trial get computed expiries", async () => {
    expect((await issue(SMI, { license_type: "lifetime" })).license.expires_at).toBeNull();
    expect((await root.call("POST", "/api/admin/licenses", { product_id: SMI, license_type: "lifetime", expires_at: "2099-01-01T00:00:00Z" })).status).toBe(400);
    for (const t of ["monthly", "annual", "trial"]) expect((await issue(SMI, { license_type: t })).license.expires_at).toBeTruthy();
    const a = (await issue(SMI, { license_type: "annual" })).license, m = (await issue(SMI, { license_type: "monthly" })).license;
    expect(Date.parse(a.expires_at)).toBeGreaterThan(Date.parse(m.expires_at) + 300 * 86400_000);
  });
  it("bulk generation creates unique keys, capped at 100", async () => {
    const r = await root.call("POST", "/api/admin/licenses/bulk", { product_id: SMI, count: 25 });
    expect(new Set(r.data.items.map((i: any) => i.key)).size).toBe(25);
    expect((await root.call("POST", "/api/admin/licenses/bulk", { product_id: SMI, count: 101 })).status).toBe(400);
  });
  it("search, filter by product/customer/status, and CSV export without keys", async () => {
    const cust = (await root.call("POST", "/api/admin/customers", { name: "Salma Trading", reference: "INV-77" })).data;
    const a = await issue(SMI, { customer_id: cust.id }); await issue(WSS);
    expect((await root.call("GET", `/api/admin/licenses?product=${SMI}`)).data.total).toBe(1);
    expect((await root.call("GET", `/api/admin/licenses?customer=${cust.id}`)).data.items[0].id).toBe(a.license.id);
    expect((await root.call("GET", "/api/admin/licenses?q=salma")).data.total).toBe(1);
    expect((await root.call("GET", "/api/admin/licenses?q=INV-77")).data.total).toBe(1);
    expect((await root.call("GET", "/api/admin/licenses?q=%25")).data.total).toBe(0); // wildcard chars are escaped
    const csv = await root.call("GET", "/api/admin/licenses/export");
    expect(csv.data).toContain("Salma Trading");
    expect(csv.data).not.toContain(a.key);
  });
  it("CSV neutralizes spreadsheet formula injection", async () => {
    const c = (await root.call("POST", "/api/admin/customers", { name: "=HYPERLINK(\"http://evil\")" })).data;
    await issue(SMI, { customer_id: c.id });
    const csv = (await root.call("GET", "/api/admin/licenses/export")).data as string;
    expect(csv).toContain("'=HYPERLINK");
  });
});

describe("activation & product isolation", () => {
  it("activates, returns a certificate verifiable offline with the public key only", async () => {
    const { key } = await issue(SMI, { license_type: "lifetime" });
    const d = await Device.create();
    const r = await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI));
    expect(r.status).toBe(200);
    expect(r.data.device_id).toBe(d.id);
    const cert = await verifyCertificate(r.data.certificate, env.signingPublicSpki);
    expect(cert).toMatchObject({ pid: SMI, did: d.id, type: "lifetime" });
  });
  it("a license for Installments can never activate WhatsApp-shoot (same generic error as unknown key)", async () => {
    const { key } = await issue(SMI);
    const d = await Device.create();
    const wrong = await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, WSS));
    const unknown = await api().call("POST", "/api/v1/license/activate", await d.body("activate", "SMH-AAAAA-AAAAA-AAAAA-AAAAA", WSS));
    expect(wrong.status).toBe(403); expect(wrong.data.error).toBe("invalid_license");
    expect(unknown.data).toEqual(wrong.data);
    expect(env._db.raw.prepare("SELECT COUNT(*) n FROM devices").get()).toEqual({ n: 0 });
  });
  it("tampering with the product id in the signed proof is rejected", async () => {
    const { key } = await issue(SMI);
    const d = await Device.create();
    const body = await d.body("activate", key, WSS); body.product_id = SMI; // sign for WSS, send as SMI
    expect((await api().call("POST", "/api/v1/license/activate", body)).data.error).toBe("invalid_signature");
  });
  it("proof of possession: someone who only knows the key cannot activate (bad signature)", async () => {
    const { key } = await issue(SMI);
    const d = await Device.create(), attacker = await Device.create();
    const body = await d.body("activate", key, SMI); body.device_public_key = attacker.spki;
    expect((await api().call("POST", "/api/v1/license/activate", body)).status).toBe(403);
  });
  it("replayed or stale proofs are refused; ASN.1 DER signatures from Android are accepted", async () => {
    const { key } = await issue(SMI);
    const d = await Device.create();
    expect((await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI, {}, { ts: Math.floor(Date.now() / 1000) - 3600 }))).data.error).toBe("stale_request");
    expect((await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI, {}, { der: true }))).status).toBe(200);
  });
  it("regression: a valid RAW signature whose first byte happens to be 0x30 is not mistaken for DER (was a 1-in-256 random rejection)", async () => {
    const { key } = await issue(SMI);
    const d = await Device.create();
    const { proofMessage } = await import("../src/services/activation");
    const { sign } = await import("node:crypto");
    const ts = Math.floor(Date.now() / 1000), msg = await proofMessage("activate", SMI, ts, key);
    let raw: Buffer | null = null;
    for (let i = 0; i < 20000 && !raw; i++) { const s = sign("sha256", Buffer.from(msg), { key: d.priv, dsaEncoding: "ieee-p1363" }); if (s[0] === 0x30) raw = s; }
    expect(raw, "could not produce a 0x30-leading signature").not.toBeNull();
    const body = { license_key: key, product_id: SMI, device_public_key: d.spki, ts, signature: Buffer.from(raw!).toString("base64url") };
    expect((await api().call("POST", "/api/v1/license/activate", body)).status).toBe(200);
  });
  it("an operation proof cannot be reused as another operation (activate proof != deactivate)", async () => {
    const { key } = await issue(SMI);
    const d = await Device.create();
    const act = await d.body("activate", key, SMI);
    await api().call("POST", "/api/v1/license/activate", act);
    expect((await api().call("POST", "/api/v1/license/deactivate", act)).data.error).toBe("invalid_signature");
  });
  it("key lookup is case/whitespace tolerant for Hub keys", async () => {
    const { key } = await issue(SMI);
    const d = await Device.create();
    expect((await api().call("POST", "/api/v1/license/activate", await d.body("activate", ` ${key.toLowerCase()} `, SMI))).status).toBe(200);
  });
});

describe("device limits, deactivation and transfers", () => {
  it("enforces max devices atomically; re-activating the same device is idempotent", async () => {
    const { key, license } = await issue(SMI, { max_devices: 2 });
    const [a, b, c] = await Promise.all([Device.create(), Device.create(), Device.create()]);
    expect((await api().call("POST", "/api/v1/license/activate", await a.body("activate", key, SMI))).status).toBe(200);
    expect((await api().call("POST", "/api/v1/license/activate", await a.body("activate", key, SMI))).status).toBe(200);
    expect((await api().call("POST", "/api/v1/license/activate", await b.body("activate", key, SMI))).status).toBe(200);
    const over = await api().call("POST", "/api/v1/license/activate", await c.body("activate", key, SMI));
    expect(over.status).toBe(409); expect(over.data.error).toBe("device_limit_reached");
    expect((await root.call("GET", `/api/admin/licenses/${license.id}`)).data.license.activation_count).toBe(2);
  });
  it("regression: one device can hold several licenses (other product, replacement license) without a 500", async () => {
    const a = await issue(SMI), b = await issue(WSS), c = await issue(SMI);
    const d = await Device.create();
    expect((await api().call("POST", "/api/v1/license/activate", await d.body("activate", a.key, SMI))).status).toBe(200);
    expect((await api().call("POST", "/api/v1/license/activate", await d.body("activate", b.key, WSS))).status).toBe(200);
    expect((await api().call("POST", "/api/v1/license/activate", await d.body("activate", c.key, SMI))).status).toBe(200);
    expect(env._db.raw.prepare("SELECT COUNT(*) n FROM devices").get()).toEqual({ n: 3 });
  });
  it("device-initiated deactivation frees a slot", async () => {
    const { key } = await issue(SMI); // max 1
    const a = await Device.create(), b = await Device.create();
    await api().call("POST", "/api/v1/license/activate", await a.body("activate", key, SMI));
    expect((await api().call("POST", "/api/v1/license/activate", await b.body("activate", key, SMI))).status).toBe(409);
    expect((await api().call("POST", "/api/v1/license/deactivate", await a.body("deactivate", key, SMI))).status).toBe(200);
    expect((await api().call("POST", "/api/v1/license/activate", await b.body("activate", key, SMI))).status).toBe(200);
    expect((await api().call("POST", "/api/v1/license/verify", await a.body("verify", key, SMI))).data.error).toBe("device_not_activated");
  });
  it("customer transfer: old phone gets a one-time code, new phone claims it, old phone is released", async () => {
    const { key, license } = await issue(SMI);
    const oldD = await Device.create(), newD = await Device.create();
    await api().call("POST", "/api/v1/license/activate", await oldD.body("activate", key, SMI));
    const req = await api().call("POST", "/api/v1/license/transfer", { step: "request", ...(await oldD.body("transfer-request", key, SMI)) });
    expect(req.status).toBe(200);
    const code = req.data.transfer_code as string;
    const claim = await api().call("POST", "/api/v1/license/transfer", { step: "claim", ...(await newD.body("transfer-claim", key, SMI, { transfer_code: code }, { extraSigned: code })) });
    expect(claim.status).toBe(200); expect(claim.data.device_id).toBe(newD.id);
    expect((await api().call("POST", "/api/v1/license/verify", await oldD.body("verify", key, SMI))).status).toBe(403);
    expect((await api().call("POST", "/api/v1/license/verify", await newD.body("verify", key, SMI))).status).toBe(200);
    expect((await root.call("GET", `/api/admin/licenses/${license.id}`)).data.license.activation_count).toBe(1);
    // single use
    const third = await Device.create();
    const again = await api().call("POST", "/api/v1/license/transfer", { step: "claim", ...(await third.body("transfer-claim", key, SMI, { transfer_code: code }, { extraSigned: code })) });
    expect(again.data.error).toBe("invalid_transfer_code");
  });
  it("a wrong transfer code does not move anything", async () => {
    const { key } = await issue(SMI);
    const a = await Device.create(), b = await Device.create();
    await api().call("POST", "/api/v1/license/activate", await a.body("activate", key, SMI));
    await api().call("POST", "/api/v1/license/transfer", { step: "request", ...(await a.body("transfer-request", key, SMI)) });
    const bad = "AAAA-BBBB-CCCC";
    const r = await api().call("POST", "/api/v1/license/transfer", { step: "claim", ...(await b.body("transfer-claim", key, SMI, { transfer_code: bad }, { extraSigned: bad })) });
    expect(r.status).toBe(403);
    expect((await api().call("POST", "/api/v1/license/verify", await a.body("verify", key, SMI))).status).toBe(200);
  });
  it("support can free a stuck device without invalidating the license", async () => {
    const { key, license } = await issue(SMI);
    const a = await Device.create(), b = await Device.create();
    await api().call("POST", "/api/v1/license/activate", await a.body("activate", key, SMI));
    const sup = await loginAs(env, "support");
    const r = await sup.call("POST", `/api/admin/licenses/${license.id}/devices/${a.id}/deactivate`, { reason: "lost phone, identity verified" });
    expect(r.status).toBe(200);
    expect((await api().call("POST", "/api/v1/license/activate", await b.body("activate", key, SMI))).status).toBe(200);
    expect((await root.call("GET", `/api/admin/licenses/${license.id}`)).data.license.status).toBe("active");
  });
});

describe("lifecycle: expiry, suspend, revoke, renew, transfer", () => {
  const expireNow = (id: string) => env._db.raw.prepare("UPDATE licenses SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);

  it("subscription expires: activate/verify refused; renewing restores access, same devices kept", async () => {
    const { key, license } = await issue(SMI, { license_type: "monthly" });
    const d = await Device.create();
    expect((await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI))).status).toBe(200);
    expireNow(license.id);
    expect((await api().call("POST", "/api/v1/license/verify", await d.body("verify", key, SMI))).data.error).toBe("license_expired");
    expect((await root.call("GET", `/api/admin/licenses/${license.id}`)).data.license.status).toBe("expired");
    const renewed = await root.call("POST", `/api/admin/licenses/${license.id}/renew`, { months: 12 });
    expect(renewed.status).toBe(200); expect(renewed.data.status).toBe("active"); expect(renewed.data.revision).toBe(2);
    expect((await api().call("POST", "/api/v1/license/verify", await d.body("verify", key, SMI))).status).toBe(200);
  });
  it("lifetime licenses cannot expire or be renewed", async () => {
    const { key, license } = await issue(SMI, { license_type: "lifetime" });
    const d = await Device.create();
    await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI));
    env._db.raw.exec("PRAGMA ignore_check_constraints = ON"); // even if data were corrupted to a past date…
    env._db.raw.prepare("UPDATE licenses SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(license.id);
    expect((await api().call("POST", "/api/v1/license/verify", await d.body("verify", key, SMI))).status).toBe(200); // …lifetime still verifies
    expect((await root.call("POST", `/api/admin/licenses/${license.id}/renew`, { months: 1 })).status).toBe(409);
  });
  it("renewal must extend, never shorten", async () => {
    const { license } = await issue(SMI, { license_type: "annual" });
    expect((await root.call("POST", `/api/admin/licenses/${license.id}/renew`, { expires_at: "2020-01-01T00:00:00Z" })).status).toBe(400);
  });
  it("suspended: refused with a distinct code, reinstated: works again; revoked is final", async () => {
    const { key, license } = await issue(SMI);
    const d = await Device.create();
    await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI));
    await root.call("POST", `/api/admin/licenses/${license.id}/suspend`, { reason: "chargeback" });
    expect((await api().call("POST", "/api/v1/license/verify", await d.body("verify", key, SMI))).data.error).toBe("license_suspended");
    await root.call("POST", `/api/admin/licenses/${license.id}/reinstate`, {});
    expect((await api().call("POST", "/api/v1/license/verify", await d.body("verify", key, SMI))).status).toBe(200);
    await root.call("POST", `/api/admin/licenses/${license.id}/revoke`, { reason: "fraud" });
    expect((await api().call("POST", "/api/v1/license/verify", await d.body("verify", key, SMI))).data.error).toBe("license_revoked");
    expect((await root.call("POST", `/api/admin/licenses/${license.id}/reinstate`, {})).status).toBe(409);
  });
  it("admin ownership transfer moves the license to another customer (devices kept unless reset)", async () => {
    const a = (await root.call("POST", "/api/admin/customers", { name: "A" })).data, b = (await root.call("POST", "/api/admin/customers", { name: "B" })).data;
    const { key, license } = await issue(SMI, { customer_id: a.id });
    const d = await Device.create();
    await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI));
    const t = await root.call("POST", `/api/admin/licenses/${license.id}/transfer`, { to_customer_id: b.id });
    expect(t.data.customer_id).toBe(b.id); expect(t.data.activation_count).toBe(1);
    const t2 = await root.call("POST", `/api/admin/licenses/${license.id}/transfer`, { to_customer_id: a.id, reset_devices: true });
    expect(t2.data.activation_count).toBe(0);
    const profile = (await root.call("GET", `/api/admin/customers/${a.id}`)).data;
    expect(profile.licenses).toHaveLength(1);
  });
});

describe("offline certificates", () => {
  it("lifetime certificate has no end: a long internet outage can never invalidate it", async () => {
    const { key } = await issue(SMI, { license_type: "lifetime" });
    const d = await Device.create();
    const r = await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI));
    const cert = (await verifyCertificate(r.data.certificate, env.signingPublicSpki))!;
    expect(cert.exp).toBeUndefined(); expect(cert.valid_until).toBeUndefined(); expect(cert.refresh_after).toBeUndefined();
  });
  it("subscription certificate grants an offline grace window but never beyond the license end", async () => {
    const { key } = await issue(SMI, { license_type: "monthly" });
    const d = await Device.create();
    const c = (await verifyCertificate((await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI))).data.certificate, env.signingPublicSpki))!;
    const now = Math.floor(Date.now() / 1000);
    expect(c.valid_until).toBeGreaterThan(now); expect(c.valid_until).toBeLessThanOrEqual(c.exp);
    expect(c.valid_until).toBeLessThanOrEqual(now + 14 * 86400 + 5);
    // an end date sooner than the grace wins
    const soon = new Date(Date.now() + 3 * 86400_000).toISOString();
    const k2 = await issue(SMI, { license_type: "monthly", expires_at: soon });
    const d2 = await Device.create();
    const c2 = (await verifyCertificate((await api().call("POST", "/api/v1/license/activate", await d2.body("activate", k2.key, SMI))).data.certificate, env.signingPublicSpki))!;
    expect(c2.valid_until).toBe(c2.exp);
  });
  it("a forged or modified certificate fails verification; certificates are bound to the device", async () => {
    const { key } = await issue(SMI);
    const d = await Device.create();
    const r = await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI));
    const [h, p, s] = r.data.certificate.split(".");
    const forged = JSON.parse(Buffer.from(p, "base64url").toString()); forged.type = "lifetime"; forged.did = "other";
    expect(await verifyCertificate(`${h}.${Buffer.from(JSON.stringify(forged)).toString("base64url")}.${s}`, env.signingPublicSpki)).toBeNull();
    expect((await verifyCertificate(r.data.certificate, env.signingPublicSpki))!.did).toBe(d.id);
  });
  it("a product without offline support gets only a short cache window", async () => {
    await product("web-only", { offline_support: false, app_type: "web" });
    const { key } = await issue("web-only", { license_type: "monthly" });
    const d = await Device.create();
    const c = (await verifyCertificate((await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, "web-only"))).data.certificate, env.signingPublicSpki))!;
    expect(c.valid_until - c.iat).toBeLessThanOrEqual(3 * 86400);
  });
});

describe("status endpoint", () => {
  it("returns non-sensitive status via headers (key never in URL)", async () => {
    const { key } = await issue(SMI);
    const r = await api().call("GET", "/api/v1/license/status", undefined, { "x-license-key": key, "x-product-id": SMI });
    expect(r.status).toBe(200);
    expect(Object.keys(r.data).sort()).toEqual(["devices_used", "expires_at", "license_id", "license_type", "max_devices", "status"]);
    expect((await api().call("GET", "/api/v1/license/status", undefined, { "x-license-key": key, "x-product-id": WSS })).status).toBe(403);
    expect((await api().call("GET", `/api/v1/license/status?license_key=${key}&product_id=${SMI}`)).status).toBe(400);
  });
});

describe("API security", () => {
  it("brute force: repeated bad keys from one IP get locked out, even for a subsequently valid key", async () => {
    const { key } = await issue(SMI);
    const d = await Device.create(), atk = new Client(env, "66.66.66.66");
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await atk.call("POST", "/api/v1/license/activate", await d.body("activate", `SMH-BAD${i}-AAAAA-AAAAA-AAAAA`, SMI))).status;
    expect(last).toBe(429);
    expect((await atk.call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI))).status).toBe(429);
    expect((await new Client(env, "77.77.77.77").call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI))).status).toBe(200); // other IPs unaffected
  });
  it("rejects malformed bodies, oversize payloads and wrong methods without leaking internals", async () => {
    const c = api();
    expect((await c.call("POST", "/api/v1/license/activate", { license_key: 5 })).status).toBe(400);
    expect((await c.call("POST", "/api/v1/license/activate", { x: "y".repeat(70_000) })).status).toBe(413);
    expect((await c.call("GET", "/api/v1/license/activate")).status).toBe(405);
    expect((await c.call("GET", "/api/nope")).status).toBe(404);
    const bad = await handleRaw("not json");
    expect(bad.status).toBe(400);
  });
  async function handleRaw(body: string) {
    const { handle } = await import("../src");
    return handle(new Request("https://x/api/v1/license/verify", { method: "POST", body, headers: { "cf-connecting-ip": "8.8.8.8" } }), env as Env);
  }
  it("admin API: unauthenticated 401, missing CSRF header 403, cross-origin 403", async () => {
    expect((await api().call("GET", "/api/admin/licenses")).status).toBe(401);
    const { handle } = await import("../src");
    const noCsrf = await handle(new Request("https://x/api/admin/licenses", { method: "POST", body: "{}", headers: { cookie: root.cookie } }), env as Env);
    expect(noCsrf.status).toBe(403);
    const cross = await handle(new Request("https://x/api/admin/licenses", { method: "POST", body: "{}", headers: { cookie: root.cookie, "x-hub-csrf": "1", origin: "https://evil.example" } }), env as Env);
    expect(cross.status).toBe(403);
  });
  it("RBAC: viewer reads only; support cannot generate; admin cannot revoke or reveal keys; only super admin can", async () => {
    const { license } = await issue(SMI);
    const viewer = await loginAs(env, "viewer"), support = await loginAs(env, "support"), admin = await loginAs(env, "admin");
    expect((await viewer.call("GET", "/api/admin/licenses")).status).toBe(200);
    expect((await viewer.call("POST", "/api/admin/licenses", { product_id: SMI })).status).toBe(403);
    expect((await viewer.call("GET", "/api/admin/audit")).status).toBe(403);
    expect((await support.call("POST", "/api/admin/licenses", { product_id: SMI })).status).toBe(403);
    expect((await support.call("POST", `/api/admin/licenses/${license.id}/suspend`, {})).status).toBe(200);
    expect((await admin.call("POST", "/api/admin/licenses", { product_id: SMI })).status).toBe(201);
    expect((await admin.call("POST", `/api/admin/licenses/${license.id}/revoke`, {})).status).toBe(403);
    expect((await admin.call("POST", `/api/admin/licenses/${license.id}/reveal-key`, {})).status).toBe(403);
    expect((await admin.call("POST", "/api/admin/products", { id: "x-prod", name: "x", app_type: "web" })).status).toBe(403);
    expect((await admin.call("POST", "/api/admin/migration/import", {})).status).toBe(403);
    expect((await admin.call("GET", "/api/admin/admins")).status).toBe(403);
  });
  it("only super admin can reveal the original key, and doing so is audited", async () => {
    const { license, key } = await issue(SMI);
    expect((await root.call("POST", `/api/admin/licenses/${license.id}/reveal-key`, {})).data.license_key).toBe(key);
    const audit = (await root.call("GET", "/api/admin/audit?kind=license")).data.items;
    expect(audit.some((a: any) => a.action === "license.reveal_key" && a.entity_id === license.id)).toBe(true);
  });
  it("login: wrong password rejected generically, account locks after repeated failures, short passwords refused", async () => {
    const c = new Client(env, "10.0.0.1");
    for (let i = 0; i < 5; i++) expect((await c.call("POST", "/api/admin/login", { email: "root@test.example", password: "wrong" + i })).status).toBe(401);
    expect((await c.call("POST", "/api/admin/login", { email: "root@test.example", password: "correct horse battery" })).status).toBe(423);
    expect((await c.call("POST", "/api/admin/login", { email: "nobody@test.example", password: "x" })).data.error).toBe("invalid_credentials");
    expect((await root.call("POST", "/api/admin/admins", { email: "a@b.co", password: "short", role: "viewer" })).data.error).toBe("weak_password");
  });
  it("bootstrap works once only and needs the secret token", async () => {
    const e2 = await makeEnv(); const c = new Client(e2);
    expect((await c.call("POST", "/api/admin/bootstrap", { token: "nope", email: "a@b.co", password: "long enough password" })).status).toBe(403);
    expect((await c.call("POST", "/api/admin/bootstrap", { token: "boot-token-for-tests", email: "a@b.co", password: "long enough password" })).status).toBe(201);
    expect((await c.call("POST", "/api/admin/bootstrap", { token: "boot-token-for-tests", email: "c@d.co", password: "long enough password" })).status).toBe(409);
  });
  it("session cookie is HttpOnly, Secure, SameSite=Strict; disabled admins lose their sessions", async () => {
    const c = new Client(env, "11.0.0.1");
    const r = await c.call("POST", "/api/admin/login", { email: "root@test.example", password: "correct horse battery" });
    const sc = r.headers.get("set-cookie")!;
    expect(sc).toMatch(/HttpOnly/); expect(sc).toMatch(/Secure/); expect(sc).toMatch(/SameSite=Strict/);
    const v = await loginAs(env, "viewer", "12.0.0.1");
    const id = (await root.call("GET", "/api/admin/admins")).data.items.find((a: any) => a.role === "viewer").id;
    await root.call("PATCH", `/api/admin/admins/${id}`, { status: "disabled" });
    expect((await v.call("GET", "/api/admin/licenses")).status).toBe(401);
  });
  it("audit log records admin actions and denied activations; responses carry no secrets", async () => {
    const { license, key } = await issue(SMI);
    await root.call("POST", `/api/admin/licenses/${license.id}/suspend`, { reason: "x" });
    const d = await Device.create();
    await api().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI));
    const audit = JSON.stringify((await root.call("GET", "/api/admin/audit")).data);
    expect(audit).toContain("license.create"); expect(audit).toContain("license.suspend");
    const ev = JSON.stringify((await root.call("GET", "/api/admin/audit?kind=activations")).data);
    expect(ev).not.toContain(key);
  });
  it("dashboard counts match", async () => {
    await issue(SMI); await issue(WSS, { license_type: "monthly" });
    const exp = await issue(SMI, { license_type: "monthly" });
    env._db.raw.prepare("UPDATE licenses SET expires_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(exp.license.id);
    const s = (await root.call("GET", "/api/admin/dashboard")).data;
    expect(s).toMatchObject({ products: 2, licenses: 3, active: 2, expired: 1, suspended: 0, activations: 0 });
  });
});

describe("assisted offline activation (apps without internet permission)", () => {
  const offline = (c: Client, licenseId: string, request: string, extra: Record<string, unknown> = { identity_verified: true }) =>
    c.call("POST", `/api/admin/licenses/${licenseId}/offline-certificate`, { activation_request: request, ...extra });

  it("issues a device-bound certificate with no end for lifetime licenses; verifiable with the public key only", async () => {
    const { license } = await issue(SMI, { license_type: "lifetime" });
    const d = await Device.create();
    const r = await offline(root, license.id, await encodeActivationRequest(d.spki));
    expect(r.status).toBe(200);
    const cert = (await verifyCertificate(r.data.certificate, env.signingPublicSpki))!;
    expect(cert).toMatchObject({ pid: SMI, did: d.id, type: "lifetime", offline_assisted: true });
    expect(cert.valid_until).toBeUndefined(); expect(cert.exp).toBeUndefined();
    expect((await root.call("GET", `/api/admin/licenses/${license.id}`)).data.license.activation_count).toBe(1);
  });
  it("subscription certificate runs to the license end (no phone-home exists), with no refresh prompt", async () => {
    const { license } = await issue(SMI, { license_type: "annual" });
    const d = await Device.create();
    const cert = (await verifyCertificate((await offline(root, license.id, await encodeActivationRequest(d.spki))).data.certificate, env.signingPublicSpki))!;
    expect(cert.valid_until).toBe(cert.exp); expect(cert.refresh_after).toBeUndefined();
  });
  it("renewal = re-issue for the same device: new expiry, device count unchanged", async () => {
    const { license } = await issue(SMI, { license_type: "monthly" });
    const d = await Device.create(), req = await encodeActivationRequest(d.spki);
    const first = (await verifyCertificate((await offline(root, license.id, req)).data.certificate, env.signingPublicSpki))!;
    await root.call("POST", `/api/admin/licenses/${license.id}/renew`, { months: 12 });
    const second = (await verifyCertificate((await offline(root, license.id, req)).data.certificate, env.signingPublicSpki))!;
    expect(second.exp).toBeGreaterThan(first.exp); expect(second.rev).toBe(2);
    expect((await root.call("GET", `/api/admin/licenses/${license.id}`)).data.license.activation_count).toBe(1);
  });
  it("respects the device limit; replacing a phone = release the old device, then issue for the new one", async () => {
    const { license } = await issue(SMI);
    const a = await Device.create(), b = await Device.create();
    await offline(root, license.id, await encodeActivationRequest(a.spki));
    const blocked = await offline(root, license.id, await encodeActivationRequest(b.spki));
    expect(blocked.status).toBe(409); expect(blocked.data.error).toBe("device_limit_reached");
    await root.call("POST", `/api/admin/licenses/${license.id}/devices/${a.id}/deactivate`, { reason: "lost phone, identity verified" });
    expect((await offline(root, license.id, await encodeActivationRequest(b.spki))).status).toBe(200);
  });
  it("requires explicit customer-verification confirmation and admin role; every issue is audited", async () => {
    const { license } = await issue(SMI);
    const req = await encodeActivationRequest((await Device.create()).spki);
    expect((await offline(root, license.id, req, {})).status).toBe(400);
    expect((await offline(await loginAs(env, "support"), license.id, req)).status).toBe(403);
    expect((await offline(await loginAs(env, "viewer"), license.id, req)).status).toBe(403);
    expect((await offline(await loginAs(env, "admin"), license.id, req, { identity_verified: true, reason: "invoice INV-1 checked" })).status).toBe(200);
    expect(JSON.stringify((await root.call("GET", "/api/admin/audit?kind=license")).data)).toContain("license.offline_certificate");
  });
  it("accepts WhatsApp-shoot's existing WSR1 request code (same layout and checksum): no new app screen needed", async () => {
    const { license } = await issue(WSS);
    const d = await Device.create();
    const wsr1 = (await encodeActivationRequest(d.spki)).replace(/^SMH-ACT1/, "WSR1");
    const r = await offline(root, license.id, wsr1);
    expect(r.status).toBe(200); expect(r.data.device_id).toBe(d.id);
  });
  it("rejects malformed, truncated or altered request codes", async () => {
    const { license } = await issue(SMI);
    const good = await encodeActivationRequest((await Device.create()).spki);
    for (const bad of ["garbage-garbage-garbage-garbage", good.slice(0, -3), good.replace(/\.[^.]+$/, ".AAAAAA"), "SMH-ACT1.AAAA.BBBBBB"]) expect((await offline(root, license.id, bad)).status).toBe(400);
    expect((await offline(root, license.id, ` ${good.slice(0, 20)}\n${good.slice(20)} `)).status).toBe(200); // copy/paste whitespace is tolerated
  });
  it("suspended, revoked and expired licenses cannot get certificates", async () => {
    const req = await encodeActivationRequest((await Device.create()).spki);
    const s = await issue(SMI), r = await issue(SMI), e = await issue(SMI, { license_type: "monthly" });
    await root.call("POST", `/api/admin/licenses/${s.license.id}/suspend`, {}); await root.call("POST", `/api/admin/licenses/${r.license.id}/revoke`, {});
    env._db.raw.prepare("UPDATE licenses SET expires_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(e.license.id);
    expect((await offline(root, s.license.id, req)).data.error).toBe("license_suspended");
    expect((await offline(root, r.license.id, req)).data.error).toBe("license_revoked");
    expect((await offline(root, e.license.id, req)).data.error).toBe("license_expired");
  });
  it("the device is then also known to the Hub: an online verify with the same key works if the app later gets internet", async () => {
    const { license, key } = await issue(SMI);
    const d = await Device.create();
    await offline(root, license.id, await encodeActivationRequest(d.spki));
    expect((await api().call("POST", "/api/v1/license/verify", await d.body("verify", key, SMI))).status).toBe(200);
  });
});
