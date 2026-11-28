export type LegacyFormat = "SMI-LIC" | "WSS1" | "SMLIC-RS256" | "PAA-EC";

export interface LegacyRecord {
  format: LegacyFormat;
  /** Canonical existing product identifier this license claims (or the adapter's fixed one if the format carries none). */
  productId: string;
  productInPayload: boolean;
  legacyId: string;
  kind: "lifetime" | "timed";
  issuedAt: string;            // ISO
  startsAt: string | null;
  expiresAt: string | null;    // ISO; null for lifetime
  customer: string | null;
  customerRef: string | null;
  binding: { policy: "device" | "first-use" | "tenant"; value: string | null };
  revision: number;
  raw: Record<string, unknown>; // parsed payload, informational. The token itself is the source of truth.
}

export type LegacyError = "malformed" | "unknown_key" | "bad_signature" | "unsupported" | "inconsistent";
export type LegacyResult = { ok: true; record: LegacyRecord } | { ok: false; error: LegacyError; detail?: string };

export interface LegacyAdapter {
  format: LegacyFormat;
  /** Canonical product id used when the payload carries none. */
  defaultProductId: string;
  /** Cheap, side-effect-free test of whether a string looks like this format. */
  sniff(token: string): boolean;
  /** Verifies the signature against the given PUBLIC keys (SPKI base64) and normalises the payload. Never mutates the token. */
  verify(token: string, publicKeysSpkiB64: string[]): Promise<LegacyResult>;
}

export const epochToIso = (s: number) => new Date(s * 1000).toISOString();
export const fail = (error: LegacyError, detail?: string): LegacyResult => ({ ok: false, error, detail });
