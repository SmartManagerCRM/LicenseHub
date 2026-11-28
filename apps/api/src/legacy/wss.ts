import { b64urlDecode, b64urlEncode, utf8 } from "../lib/util";
import { importSpki, verifyEs256Der } from "../lib/crypto";
import { epochToIso, fail, type LegacyAdapter, type LegacyResult } from "./types";

/** WhatsApp-shoot `WSS1.<payload>.<sig>`: ECDSA DER over "WSS-LICENSE-v1\n" + exact payload bytes; strict key=value payload. */
const DOMAIN = "WSS-LICENSE-v1\n";
const VALUE = /^[A-Za-z0-9._:\-]{1,64}$/;
const ORDER = ["v", "product", "id", "policy", "entitlement", "issued", "expires", "rev", "ref", "bind"];

function strictDecode(s: string): Uint8Array | null {
  try { const b = b64urlDecode(s); return b64urlEncode(b) === s ? b : null; } catch { return null; }
}

export function parseWssPayload(bytes: Uint8Array): Record<string, string> | null {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
  if (!text.endsWith("\n")) return null;
  const out: Record<string, string> = {};
  let lastIdx = -1;
  for (const line of text.slice(0, -1).split("\n")) {
    const eq = line.indexOf("=");
    if (eq < 1) return null;
    const k = line.slice(0, eq), v = line.slice(eq + 1);
    const idx = ORDER.indexOf(k);
    if (idx < 0 || idx <= lastIdx || !VALUE.test(v)) return null; // unknown, duplicate or re-ordered key
    lastIdx = idx; out[k] = v;
  }
  return out;
}

export const wssAdapter: LegacyAdapter = {
  format: "WSS1",
  defaultProductId: "com.smartmanager.whatsappshoot.lifetime",
  sniff: (t) => /^WSS1\./.test(t.replace(/\s+/g, "")),
  async verify(token, keys): Promise<LegacyResult> {
    const parts = token.replace(/\s+/g, "").split(".");
    if (parts.length !== 3 || parts[0] !== "WSS1") return fail("malformed");
    const payload = strictDecode(parts[1]), sig = strictDecode(parts[2]);
    if (!payload || !sig || payload.length === 0 || payload.length > 1024 || sig.length === 0 || sig.length > 80) return fail("malformed");
    const signed = new Uint8Array([...utf8(DOMAIN), ...payload]);
    let ok = false;
    for (const k of keys) {
      try { if (await verifyEs256Der(await importSpki(k), sig, signed)) { ok = true; break; } } catch { /* try next key */ }
    }
    if (!ok) return fail(keys.length ? "bad_signature" : "unknown_key");
    const p = parseWssPayload(payload);
    if (!p || p.v !== "1" || !p.product || !p.id || !p.issued) return fail("malformed");
    const lifetime = p.entitlement === "lifetime";
    if (!lifetime && p.entitlement !== "term") return fail("unsupported", `entitlement ${p.entitlement}`);
    if (lifetime && p.expires) return fail("inconsistent", "lifetime with expiry");
    if (!lifetime && !p.expires) return fail("inconsistent", "term without expiry");
    const deviceBound = p.policy === "device-bound";
    if (!deviceBound && p.policy !== "first-use") return fail("unsupported", `policy ${p.policy}`);
    if (deviceBound !== !!p.bind) return fail("inconsistent", "policy/bind mismatch");
    return {
      ok: true,
      record: {
        format: "WSS1", productId: p.product, productInPayload: true, legacyId: p.id,
        kind: lifetime ? "lifetime" : "timed",
        issuedAt: epochToIso(Number(p.issued)), startsAt: null,
        expiresAt: lifetime ? null : epochToIso(Number(p.expires)),
        customer: null, customerRef: p.ref ?? null,
        binding: { policy: deviceBound ? "device" : "first-use", value: p.bind ?? null },
        revision: p.rev ? Number(p.rev) : 0, raw: p,
      },
    };
  },
};
