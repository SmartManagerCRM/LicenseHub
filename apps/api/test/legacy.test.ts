import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { ADAPTERS } from "../src/legacy";
import { parseWssPayload } from "../src/legacy/wss";
import { derToRaw } from "../src/lib/crypto";
import { b64urlEncode } from "../src/lib/util";

const fx = (n: string) => readFileSync(new URL(`./fixtures/installments/${n}`, import.meta.url), "utf8");
const TEST_KEY = fx("TEST_public_key.spki.b64").trim();
const ecPair = () => {
  const kp = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { priv: kp.privateKey, spki: (kp.publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64") };
};
const b64u = (b: Buffer | Uint8Array) => b64urlEncode(b);

describe("Installments SMI-LIC: genuine files from the existing generator", () => {
  const a = ADAPTERS["SMI-LIC"];
  it("verifies the real sample lifetime license against the published test key", async () => {
    const r = await a.verify(fx("sample-lifetime.smilic"), [TEST_KEY]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.record.kind).toBe("lifetime");
      expect(r.record.expiresAt).toBeNull();
      expect(r.record.productId).toBe("smartmanager-installments");
      expect(r.record.binding).toEqual({ policy: "device", value: "0000-1111-2222-3333-4444" });
    }
  });
  it("verifies real duration samples and preserves their end dates", async () => {
    const valid = await a.verify(fx("sample-duration-valid-until-2099.smilic"), [TEST_KEY]);
    const expired = await a.verify(fx("sample-duration-expired-2021.smilic"), [TEST_KEY]);
    expect(valid.ok && valid.record.expiresAt?.startsWith("2099-12-3")).toBe(true);
    expect(expired.ok && expired.record.expiresAt?.startsWith("2021-01-0")).toBe(true);
    expect(valid.ok && valid.record.kind).toBe("timed");
  });
  it("accepts the one-line text form SMI-LIC-1.<b64url(file)>", async () => {
    const text = "SMI-LIC-1." + b64u(Buffer.from(fx("sample-lifetime.smilic").trim()));
    expect((await a.verify(text, [TEST_KEY])).ok).toBe(true);
  });
  it("rejects a different key (unknown kid) and a flipped signature bit", async () => {
    expect(await a.verify(fx("sample-lifetime.smilic"), [ecPair().spki])).toMatchObject({ ok: false, error: "unknown_key" });
    const f = JSON.parse(fx("sample-lifetime.smilic"));
    const sig = Buffer.from(f.sig.replace(/-/g, "+").replace(/_/g, "/"), "base64"); sig[sig.length - 1] ^= 1;
    f.sig = b64u(sig);
    expect(await a.verify(JSON.stringify(f), [TEST_KEY])).toMatchObject({ ok: false, error: "bad_signature" });
  });
  it("rejects a tampered payload (extending an expiry breaks the signature)", async () => {
    const f = JSON.parse(fx("sample-duration-expired-2021.smilic"));
    const p = JSON.parse(Buffer.from(f.payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString());
    p.expiresAt = 4102444800;
    f.payload = b64u(Buffer.from(JSON.stringify(p)));
    expect((await a.verify(JSON.stringify(f), [TEST_KEY])).ok).toBe(false);
  });
  it("rejects garbage without throwing", async () => {
    for (const g of ["", "not json", "{}", '{"fmt":"SMI-LIC"}']) expect((await a.verify(g, [TEST_KEY])).ok).toBe(false);
  });
});

describe("WhatsApp-shoot WSS1", () => {
  const a = ADAPTERS.WSS1;
  const { priv, spki } = ecPair();
  const make = (payload: string, key = priv, domain = "WSS-LICENSE-v1\n") => {
    const p = Buffer.from(payload);
    const sig = sign("sha256", Buffer.concat([Buffer.from(domain), p]), { key, dsaEncoding: "der" });
    return `WSS1.${b64u(p)}.${b64u(sig)}`;
  };
  const ID = "WSS-0123-4567-89AB-CDEF-0123-4567-89AB-CDEF";
  const base = `v=1\nproduct=com.smartmanager.whatsappshoot.lifetime\nid=${ID}\npolicy=first-use\nentitlement=lifetime\nissued=1760000000\nref=ORDER-1\n`;
  it("verifies a first-use lifetime license with domain separation", async () => {
    const r = await a.verify(make(base), [spki]);
    expect(r.ok && r.record.binding.policy).toBe("first-use");
    expect(r.ok && r.record.expiresAt).toBeNull();
    expect(r.ok && r.record.legacyId).toBe(ID);
  });
  it("verifies term + device-bound + rev (v1.1 additions)", async () => {
    const t = `v=1\nproduct=com.smartmanager.whatsappshoot.lifetime\nid=${ID}\npolicy=device-bound\nentitlement=term\nissued=1760000000\nexpires=1790000000\nrev=3\nbind=abc_DEF-123\n`;
    const r = await a.verify(make(t), [spki]);
    expect(r.ok && r.record.revision).toBe(3);
    expect(r.ok && r.record.kind).toBe("timed");
    expect(r.ok && r.record.binding.value).toBe("abc_DEF-123");
  });
  it("rejects a signature made without the domain prefix (cross-protocol replay)", async () => {
    expect((await a.verify(make(base, priv, "WSS-CONTROL-v1\n"), [spki])).ok).toBe(false);
  });
  it("rejects the wrong key, re-ordered keys, lifetime with expiry, bind on first-use", async () => {
    expect((await a.verify(make(base), [ecPair().spki])).ok).toBe(false);
    expect((await a.verify(make(base.replace("product=com.smartmanager.whatsappshoot.lifetime\nid=" + ID, "id=" + ID + "\nproduct=com.smartmanager.whatsappshoot.lifetime")), [spki])).ok).toBe(false);
    expect((await a.verify(make(base.replace("lifetime\nissued", "lifetime\nexpires=1790000000\nissued")), [spki])).ok).toBe(false);
    expect((await a.verify(make(base + "bind=zzz\n"), [spki])).ok).toBe(false);
  });
  it("strict parser refuses duplicates, unknown keys and missing trailing newline", () => {
    const u = (s: string) => parseWssPayload(Buffer.from(s));
    expect(u("v=1\nv=1\n")).toBeNull();
    expect(u("v=1\nevil=1\n")).toBeNull();
    expect(u("v=1")).toBeNull();
    expect(u("v=1\n")).toEqual({ v: "1" });
  });
});

describe("Video Funnel RS256 .smlic", () => {
  const a = ADAPTERS["SMLIC-RS256"];
  const kp = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const spki = (kp.publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
  const jws = (payload: object, alg = "RS256", key = kp.privateKey) => {
    const h = b64u(Buffer.from(JSON.stringify({ alg, typ: "JWT" }))), p = b64u(Buffer.from(JSON.stringify(payload)));
    return `${h}.${p}.${b64u(sign("sha256", Buffer.from(`${h}.${p}`), key))}`;
  };
  const claims = { lid: "L-1", pid: "smartmanager-whatsapp-video-funnel", client_name: "Acme", tenant_id: "t1", tenant_slug: "acme", iat: 1760000000, type: "LIFETIME", features: [], max_numbers: 1 };
  it("verifies LIFETIME tokens and .smlic file wrappers", async () => {
    const t = jws(claims);
    const r = await a.verify(JSON.stringify({ format: "smlic/1", token: t }), [spki]);
    expect(r.ok && r.record.kind).toBe("lifetime");
    expect(r.ok && r.record.binding).toEqual({ policy: "tenant", value: "t1" });
  });
  it("LIMITED expiry keeps the Worker's end-of-UTC-day semantics", async () => {
    const exp = Date.UTC(2027, 0, 31, 10, 0, 0) / 1000;
    const r = await a.verify(jws({ ...claims, type: "LIMITED", exp }), [spki]);
    expect(r.ok && r.record.expiresAt).toBe("2027-01-31T23:59:59.000Z");
  });
  it("refuses alg=none / HS256 downgrade, wrong key, LIFETIME with exp", async () => {
    expect((await a.verify(jws(claims, "none"), [spki])).ok).toBe(false);
    expect((await a.verify(jws(claims, "HS256"), [spki])).ok).toBe(false);
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect((await a.verify(jws(claims, "RS256", other.privateKey), [spki])).ok).toBe(false);
    expect((await a.verify(jws({ ...claims, exp: 1790000000 }), [spki])).ok).toBe(false);
  });
});

describe("Personal-AI EC token (no product in payload)", () => {
  const a = ADAPTERS["PAA-EC"];
  const { priv, spki } = ecPair();
  const make = (text: string) => { const p = Buffer.from(text); return `${b64u(p)}.${b64u(sign("sha256", p, { key: priv, dsaEncoding: "der" }))}`; };
  it("verifies LIFETIME and TIMED; reports that product is not in the payload", async () => {
    const life = await a.verify(make("v=1\nid=P-1\ntype=LIFETIME\ndevice=D1\nissued=1760000000\nexpires=0\ncustomer=Bob\n"), [spki]);
    expect(life.ok && life.record.productInPayload).toBe(false);
    expect(life.ok && life.record.expiresAt).toBeNull();
    const timed = await a.verify(make("v=1\nid=P-2\ntype=TIMED\ndevice=D1\nissued=1760000000\nexpires=1790000000\ncustomer=Bob\n"), [spki]);
    expect(timed.ok && timed.record.kind).toBe("timed");
  });
  it("rejects TIMED without expiry and bad signatures", async () => {
    expect((await a.verify(make("v=1\nid=P-3\ntype=TIMED\ndevice=D1\nissued=1\nexpires=0\n"), [spki])).ok).toBe(false);
    expect((await a.verify(make("v=1\nid=P-1\ntype=LIFETIME\ndevice=D1\nissued=1\nexpires=0\n"), [ecPair().spki])).ok).toBe(false);
  });
});

describe("DER -> P1363 conversion", () => {
  it("handles short/long integers and rejects malformed DER", () => {
    for (let i = 0; i < 50; i++) {
      const { priv } = ecPair();
      const der = sign("sha256", Buffer.from("x" + i), { key: priv, dsaEncoding: "der" });
      expect(derToRaw(new Uint8Array(der))?.length).toBe(64);
    }
    expect(derToRaw(new Uint8Array([0x30, 0x02, 0x02, 0x00]))).toBeNull();
    expect(derToRaw(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});
