import { b64Decode, b64urlDecode, fromUtf8, utf8 } from "../lib/util";
import { epochToIso, fail, type LegacyAdapter, type LegacyResult } from "./types";

/** WhatsApp Video Funnel `.smlic` / compact JWS, RS256 (RSASSA-PKCS1-v1_5, SHA-256). */
function extract(input: string): string {
  const t = input.trim();
  if (t.startsWith("{")) { try { return String(JSON.parse(t).token ?? "").trim(); } catch { return ""; } }
  return t;
}

export const funnelAdapter: LegacyAdapter = {
  format: "SMLIC-RS256",
  defaultProductId: "smartmanager-whatsapp-video-funnel",
  sniff: (t) => { const x = extract(t); return x.split(".").length === 3 && /"alg"/.test(safeHeader(x)); },
  async verify(token, keys): Promise<LegacyResult> {
    const parts = extract(token).split(".");
    if (parts.length !== 3) return fail("malformed");
    let header: any, payload: any, sig: Uint8Array;
    try {
      header = JSON.parse(fromUtf8(b64urlDecode(parts[0])));
      payload = JSON.parse(fromUtf8(b64urlDecode(parts[1])));
      sig = b64urlDecode(parts[2]);
    } catch { return fail("malformed"); }
    if (header.alg !== "RS256") return fail("unsupported", `alg ${header.alg}`); // never accept alg none / HS256 confusion
    let ok = false;
    for (const k of keys) {
      try {
        const pub = await crypto.subtle.importKey("spki", b64Decode(k), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
        if (await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pub, sig, utf8(`${parts[0]}.${parts[1]}`))) { ok = true; break; }
      } catch { /* wrong key type: try next */ }
    }
    if (!ok) return fail(keys.length ? "bad_signature" : "unknown_key");
    if (typeof payload.lid !== "string" || typeof payload.pid !== "string" || typeof payload.iat !== "number") return fail("malformed");
    const lifetime = payload.type === "LIFETIME";
    if (!lifetime && payload.type !== "LIMITED") return fail("unsupported", `type ${payload.type}`);
    if (lifetime && payload.exp != null) return fail("inconsistent", "LIFETIME with exp");
    if (!lifetime && typeof payload.exp !== "number") return fail("inconsistent", "LIMITED without exp");
    // The Worker treats exp as valid through the end of that UTC day; preserve that exact semantics.
    const expIso = lifetime ? null : new Date(Math.floor(payload.exp / 86400) * 86400 * 1000 + 86399_000).toISOString();
    return {
      ok: true,
      record: {
        format: "SMLIC-RS256", productId: payload.pid, productInPayload: true, legacyId: payload.lid,
        kind: lifetime ? "lifetime" : "timed", issuedAt: epochToIso(payload.iat), startsAt: null, expiresAt: expIso,
        customer: payload.client_name ?? null, customerRef: payload.tenant_slug ?? null,
        binding: { policy: "tenant", value: payload.tenant_id ?? null }, revision: 1, raw: payload,
      },
    };
  },
};
function safeHeader(t: string): string { try { return fromUtf8(b64urlDecode(t.split(".")[0])); } catch { return ""; } }
