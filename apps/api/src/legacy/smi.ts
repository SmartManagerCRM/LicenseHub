import { b64urlDecode, fromUtf8, hex, sha256 } from "../lib/util";
import { importSpki, verifyEs256Der } from "../lib/crypto";
import { epochToIso, fail, type LegacyAdapter, type LegacyResult } from "./types";

/** Installments `.smilic` (JSON file or `SMI-LIC-1.<b64url(file)>`), ES256 DER over the exact payload bytes. */
const TEXT_PREFIX = "SMI-LIC-1.";

async function kidOf(spkiB64: string): Promise<string> {
  return hex((await sha256(b64urlDecode(spkiB64))).slice(0, 4));
}

export const smiAdapter: LegacyAdapter = {
  format: "SMI-LIC",
  defaultProductId: "smartmanager-installments",
  sniff: (t) => t.trim().startsWith(TEXT_PREFIX) || /"fmt"\s*:\s*"SMI-LIC"/.test(t),
  async verify(token, keys): Promise<LegacyResult> {
    let file: any;
    try {
      let t = token.trim().replace(/^﻿/, "").trim();
      if (t.startsWith(TEXT_PREFIX)) t = fromUtf8(b64urlDecode(t.slice(TEXT_PREFIX.length)));
      file = JSON.parse(t);
      if (file.fmt !== "SMI-LIC" || file.alg !== "ES256" || typeof file.kid !== "string") return fail("malformed");
    } catch { return fail("malformed"); }
    let payloadBytes: Uint8Array, sig: Uint8Array;
    try { payloadBytes = b64urlDecode(file.payload); sig = b64urlDecode(file.sig); } catch { return fail("malformed"); }

    let spki: string | undefined;
    for (const k of keys) if ((await kidOf(k)) === file.kid) { spki = k; break; }
    if (!spki) return fail("unknown_key");
    if (!(await verifyEs256Der(await importSpki(spki), sig, payloadBytes))) return fail("bad_signature");

    let p: any;
    try { p = JSON.parse(fromUtf8(payloadBytes)); } catch { return fail("malformed"); }
    if (p.v !== 1) return fail("unsupported", `schema v${p.v}`);
    if (typeof p.licenseId !== "string" || typeof p.product !== "string" || typeof p.issuedAt !== "number") return fail("malformed");
    if (p.type !== "lifetime" && p.type !== "duration") return fail("malformed");
    if (p.type === "duration" && typeof p.expiresAt !== "number") return fail("inconsistent", "duration without expiry");
    if (p.type === "lifetime" && p.expiresAt != null) return fail("inconsistent", "lifetime with expiry");
    return {
      ok: true,
      record: {
        format: "SMI-LIC", productId: p.product, productInPayload: true, legacyId: p.licenseId,
        kind: p.type === "lifetime" ? "lifetime" : "timed",
        issuedAt: epochToIso(p.issuedAt), startsAt: typeof p.startAt === "number" ? epochToIso(p.startAt) : null,
        expiresAt: p.type === "duration" ? epochToIso(p.expiresAt) : null,
        customer: p.customerName ?? null, customerRef: p.customerRef ?? null,
        binding: { policy: "device", value: typeof p.deviceId === "string" ? p.deviceId : null },
        revision: typeof p.revision === "number" ? p.revision : 1, raw: p,
      },
    };
  },
};
