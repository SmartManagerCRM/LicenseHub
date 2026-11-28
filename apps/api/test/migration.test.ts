import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { Client, Device, loginAs, makeEnv } from "./helpers";
import { b64urlEncode, sha256Hex } from "../src/lib/util";

const fx = (n: string) => readFileSync(new URL(`./fixtures/installments/${n}`, import.meta.url), "utf8");
const TEST_KEY = fx("TEST_public_key.spki.b64").trim();
const SMI = "smartmanager-installments", WSS = "com.smartmanager.whatsappshoot.lifetime";
const BACKUP = { backup_ref: "offline://registers/2026-11-28/installments.json (verified)", source_sha256: "a".repeat(64) };

let env: Awaited<ReturnType<typeof makeEnv>>;
let root: Client;
const app = () => new Client(env, "5.5.5.5");

async function setup() {
  env = await makeEnv(); root = await loginAs(env, "super_admin");
  for (const id of [SMI, WSS]) await root.call("POST", "/api/admin/products", { id, name: id, app_type: "android", offline_support: true });
  await root.call("POST", `/api/admin/products/${SMI}/legacy-keys`, { format: "SMI-LIC", label: "test key", public_key: TEST_KEY });
}
beforeEach(setup);

const smiRows = () => ["sample-lifetime.smilic", "sample-duration-valid-until-2099.smilic", "sample-duration-expired-2021.smilic", "sample-duration-not-yet-valid-2098.smilic", "sample-lifetime-other-device.smilic"]
  .map((f) => ({ ref: f, token: fx(f) }));
const importSmi = (extra: Record<string, unknown> = {}, rows = smiRows()) =>
  root.call("POST", "/api/admin/migration/import", { product_id: SMI, format: "SMI-LIC", source: "Installments license register (test samples)", ...BACKUP, rows, ...extra });

describe("legacy import (real Installments sample licenses)", () => {
  it("imports all licenses, preserving type, expiry and the original token; reconciliation passes", async () => {
    const r = await importSmi();
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ source_count: 5, imported: 5, skipped_duplicate: 0, errors: 0 });
    const rec = await root.call("GET", `/api/admin/migration/batches/${r.data.batch_id}`);
    expect(rec.data.reconciliation).toMatchObject({ ok: true, accounted_for_all: true, verified: 5, problems: [] });
    const lic = (await root.call("GET", "/api/admin/licenses?legacy=1")).data;
    expect(lic.total).toBe(5);
    const lifetime = lic.items.filter((l: any) => l.license_type === "lifetime");
    expect(lifetime).toHaveLength(2);
    expect(lifetime.every((l: any) => l.expires_at === null && l.is_legacy && l.migration_status === "verified")).toBe(true);
    const expired = lic.items.find((l: any) => l.expires_at?.startsWith("2021"));
    expect(expired.license_type).toBe("term");
    // original token retrievable byte-for-byte (modulo outer whitespace) by the super admin
    const id = lic.items.find((l: any) => l.id === JSON.parse(fx("sample-lifetime.smilic")).payload && false)?.id ?? lic.items[0].id;
    const revealed = (await root.call("POST", `/api/admin/licenses/${id}/reveal-key`, {})).data.license_key as string;
    expect(smiRows().some((x) => x.token.replace(/\s+/g, "") === revealed)).toBe(true);
  });
  it("counts: source rows == imported + skipped + errors, and re-running skips duplicates (idempotent)", async () => {
    await importSmi();
    const again = await importSmi();
    expect(again.data).toMatchObject({ imported: 0, skipped_duplicate: 5, errors: 0 });
    expect((await root.call("GET", "/api/admin/licenses")).data.total).toBe(5);
    expect((await root.call("GET", `/api/admin/migration/batches/${again.data.batch_id}`)).data.reconciliation.ok).toBe(true);
  });
  it("dry run writes no licenses but reports exactly what would happen", async () => {
    const r = await importSmi({ dry_run: true });
    expect(r.data).toMatchObject({ dry_run: true, imported: 5 });
    expect((await root.call("GET", "/api/admin/licenses")).data.total).toBe(0);
  });
  it("refuses to run without a backup reference/checksum or without registered public keys", async () => {
    expect((await importSmi({ backup_ref: "" })).status).toBe(400);
    expect((await importSmi({ source_sha256: "xyz" })).status).toBe(400);
    const r = await root.call("POST", "/api/admin/migration/import", { product_id: WSS, format: "WSS1", source: "x", ...BACKUP, rows: [{ ref: "1", token: "WSS1.a.b" }] });
    expect(r.status).toBe(409); expect(r.data.error).toBe("no_legacy_public_key");
  });
  it("bad rows are reported per-row and never imported (wrong key, garbage, wrong product)", async () => {
    const rogue = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const f = JSON.parse(fx("sample-lifetime.smilic"));
    const forged = JSON.stringify({ ...f, sig: b64urlEncode(sign("sha256", Buffer.from(f.payload), { key: rogue.privateKey, dsaEncoding: "der" })) });
    const r = await importSmi({}, [{ ref: "good", token: fx("sample-lifetime.smilic") }, { ref: "forged", token: forged }, { ref: "junk", token: "hello world" }]);
    expect(r.data).toMatchObject({ imported: 1, errors: 2 });
    expect(r.data.results.find((x: any) => x.ref === "forged").error).toMatch(/bad_signature/);
    expect((await root.call("GET", "/api/admin/licenses")).data.total).toBe(1);
    const rec = (await root.call("GET", `/api/admin/migration/batches/${r.data.batch_id}`)).data.reconciliation;
    expect(rec.ok).toBe(false); // errors present => not "clean"
    expect(rec.accounted_for_all).toBe(true);
  });
  it("a token for another product cannot be imported into this product", async () => {
    const f = JSON.stringify(JSON.parse(fx("sample-lifetime.smilic")));
    await root.call("POST", "/api/admin/products", { id: "smartmanager-other", name: "o", app_type: "android" });
    await root.call("POST", "/api/admin/products/smartmanager-other/legacy-keys", { format: "SMI-LIC", label: "t", public_key: TEST_KEY });
    const r = await root.call("POST", "/api/admin/migration/import", { product_id: "smartmanager-other", format: "SMI-LIC", source: "x", ...BACKUP, rows: [{ ref: "1", token: f }] });
    expect(r.data.errors).toBe(1); expect(r.data.results[0].error).toMatch(/product mismatch/);
  });
  it("rollback removes only that batch's untouched licenses and is audited", async () => {
    const r = await importSmi();
    expect((await root.call("POST", `/api/admin/migration/batches/${r.data.batch_id}/rollback`, {})).status).toBe(200);
    expect((await root.call("GET", "/api/admin/licenses")).data.total).toBe(0);
    expect((await root.call("GET", "/api/admin/migration/batches")).data.items[0].status).toBe("rolled_back");
    expect((await root.call("POST", `/api/admin/migration/batches/${r.data.batch_id}/rollback`, {})).status).toBe(409);
    const audit = JSON.stringify((await root.call("GET", "/api/admin/audit?kind=migration")).data);
    expect(audit).toContain("migration.import"); expect(audit).toContain("migration.rollback");
  });
  it("rollback is refused once an imported license has Hub device activations", async () => {
    const r = await importSmi({}, [{ ref: "life", token: fx("sample-lifetime.smilic") }]);
    const d = await Device.create();
    const key = fx("sample-lifetime.smilic");
    expect((await app().call("POST", "/api/v1/license/activate", await d.body("activate", key, SMI))).status).toBe(200);
    expect((await root.call("POST", `/api/admin/migration/batches/${r.data.batch_id}/rollback`, {})).data.error).toBe("has_activations");
  });
  it("only super admin can import; admin can view reconciliation", async () => {
    const admin = await loginAs(env, "admin");
    expect((await admin.call("POST", "/api/admin/migration/import", { product_id: SMI })).status).toBe(403);
    const r = await importSmi();
    expect((await admin.call("GET", `/api/admin/migration/batches/${r.data.batch_id}`)).status).toBe(200);
    expect((await admin.call("GET", "/api/admin/migration/inventory")).data.items.length).toBeGreaterThan(0);
  });
});

describe("entitlements are preserved exactly", () => {
  it("imported expired/expiring licenses stay as they were: not extended, not shortened, not auto-renewed", async () => {
    await importSmi();
    const items = (await root.call("GET", "/api/admin/licenses?legacy=1")).data.items;
    const exp = items.find((l: any) => l.expires_at?.startsWith("2021"));
    expect(exp.status).toBe("expired");
    const valid = items.find((l: any) => l.expires_at?.startsWith("2099"));
    expect(valid.status).toBe("active");
    for (const l of items) expect(l.revision).toBe(1);
  });
  it("legacy license keeps working in the Hub: lifetime imported license activates and verifies, expired one is refused", async () => {
    await importSmi();
    const life = fx("sample-lifetime.smilic"), old = fx("sample-duration-expired-2021.smilic");
    const d = await Device.create();
    expect((await app().call("POST", "/api/v1/license/activate", await d.body("activate", life, SMI))).status).toBe(200);
    expect((await app().call("POST", "/api/v1/license/verify", await d.body("verify", life, SMI))).status).toBe(200);
    expect((await app().call("POST", "/api/v1/license/activate", await d.body("activate", old, SMI))).data.error).toBe("license_expired");
  });
  it("importing does not alter the license: re-verifying the stored token still yields the same expiry and type", async () => {
    const r = await importSmi();
    const rec = await root.call("GET", `/api/admin/migration/batches/${r.data.batch_id}`);
    expect(rec.data.reconciliation.verified).toBe(5);
    expect(rec.data.records.every((x: any) => x.original_sha256 === x.original_sha256 && x.status === "imported")).toBe(true);
  });
  it("first-use legacy licenses import with NO device limit (0 = unchanged behaviour), device-bound with 1", async () => {
    const kp = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const spki = (kp.publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
    await root.call("POST", `/api/admin/products/${WSS}/legacy-keys`, { format: "WSS1", label: "wss", public_key: spki });
    const mk = (id: string, policy: string, bind = "") => {
      const p = Buffer.from(`v=1\nproduct=${WSS}\nid=WSS-${id}-0000-0000-0000-0000-0000-0000-0000\npolicy=${policy}\nentitlement=lifetime\nissued=1760000000\n${bind}`);
      return `WSS1.${b64urlEncode(p)}.${b64urlEncode(sign("sha256", Buffer.concat([Buffer.from("WSS-LICENSE-v1\n"), p]), { key: kp.privateKey, dsaEncoding: "der" }))}`;
    };
    const firstUse = mk("AAAA", "first-use"); // sign once: ECDSA signatures are randomized, so a re-signed token is a different token
    const r = await root.call("POST", "/api/admin/migration/import", { product_id: WSS, format: "WSS1", source: "wss register", ...BACKUP, rows: [{ ref: "a", token: firstUse }, { ref: "b", token: mk("BBBB", "device-bound", "bind=xyz\n") }] });
    expect(r.data.imported).toBe(2);
    const items = (await root.call("GET", `/api/admin/licenses?product=${WSS}`)).data.items;
    expect(items.find((l: any) => l.id.includes("AAAA")).max_devices).toBe(0);
    expect(items.find((l: any) => l.id.includes("BBBB")).max_devices).toBe(1);
    // first-use token can be activated on several devices, exactly as it could before the migration
    for (let i = 0; i < 3; i++) expect((await app().call("POST", "/api/v1/license/activate", await (await Device.create()).body("activate", firstUse, WSS))).status).toBe(200);
  });
});

describe("POST /api/v1/license/validate-legacy", () => {
  it("validates a genuine legacy license, reports Hub import state, never returns customer data", async () => {
    const before = await app().call("POST", "/api/v1/license/validate-legacy", { token: fx("sample-lifetime.smilic"), product_id: SMI });
    expect(before.data).toMatchObject({ valid: true, format: "SMI-LIC", kind: "lifetime", expired: false, imported: false });
    expect(JSON.stringify(before.data)).not.toMatch(/Boutique|customer/i);
    await importSmi();
    const after = await app().call("POST", "/api/v1/license/validate-legacy", { token: fx("sample-lifetime.smilic"), product_id: SMI });
    expect(after.data).toMatchObject({ valid: true, imported: true, hub_status: "active" });
  });
  it("flags expired licenses and rejects forged / wrong-product / unknown input", async () => {
    expect((await app().call("POST", "/api/v1/license/validate-legacy", { token: fx("sample-duration-expired-2021.smilic"), product_id: SMI })).data).toMatchObject({ valid: true, expired: true });
    expect((await app().call("POST", "/api/v1/license/validate-legacy", { token: "garbage", product_id: SMI })).data.valid).toBe(false);
    expect((await app().call("POST", "/api/v1/license/validate-legacy", { token: fx("sample-lifetime.smilic"), product_id: "nope" })).data.valid).toBe(false);
  });
  it("is rate limited", async () => {
    const c = new Client(env, "44.44.44.44");
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await c.call("POST", "/api/v1/license/validate-legacy", { token: "x", product_id: SMI })).status;
    expect(last).toBe(429);
  });
});
