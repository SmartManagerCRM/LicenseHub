import { b64urlDecode, fromUtf8 } from "../lib/util";
import { importSpki, verifyEs256Der } from "../lib/crypto";
import { epochToIso, fail, type LegacyAdapter, type LegacyResult } from "./types";

/** Personal-AI-Assistant: `b64url(text payload).b64url(sig)`, ES256 DER over the payload bytes. The payload has NO product id. */
export const paaAdapter: LegacyAdapter = {
  format: "PAA-EC",
  defaultProductId: "com.smartmanager.ai",
  sniff: (t) => /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(t.trim()),
  async verify(token, keys): Promise<LegacyResult> {
    const parts = token.trim().split(".");
    if (parts.length !== 2) return fail("malformed");
    let payloadBytes: Uint8Array, sig: Uint8Array;
    try { payloadBytes = b64urlDecode(parts[0]); sig = b64urlDecode(parts[1]); } catch { return fail("malformed"); }
    let ok = false;
    for (const k of keys) {
      try { if (await verifyEs256Der(await importSpki(k), sig, payloadBytes)) { ok = true; break; } } catch { /* next */ }
    }
    if (!ok) return fail(keys.length ? "bad_signature" : "unknown_key");
    const m: Record<string, string> = {};
    for (const line of fromUtf8(payloadBytes).split("\n")) { const i = line.indexOf("="); if (i > 0) m[line.slice(0, i)] = line.slice(i + 1); }
    if (m.v !== "1" || !m.id || !m.device || !/^\d+$/.test(m.issued ?? "")) return fail("malformed");
    if (m.type !== "LIFETIME" && m.type !== "TIMED") return fail("malformed");
    const lifetime = m.type === "LIFETIME";
    if (!lifetime && !(Number(m.expires) > 0)) return fail("inconsistent", "TIMED without expiry");
    return {
      ok: true,
      record: {
        format: "PAA-EC", productId: "com.smartmanager.ai", productInPayload: false, legacyId: m.id,
        kind: lifetime ? "lifetime" : "timed", issuedAt: epochToIso(Number(m.issued)), startsAt: null,
        expiresAt: lifetime ? null : epochToIso(Number(m.expires)),
        customer: m.customer || null, customerRef: null, binding: { policy: "device", value: m.device }, revision: 1, raw: m,
      },
    };
  },
};
