import type { Env } from "../env";
import { b64Decode, b64urlDecode, b64urlEncode, hex, randomBytes, sha256, utf8, fromUtf8, HttpError } from "./util";

// ---------- license keys ----------
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"; // no I, L, O, U, 0, 1: unambiguous (30 chars)

/** SMH-XXXXX-XXXXX-XXXXX-XXXXX : 20 symbols from a 30-char alphabet ≈ 98 bits of entropy. */
export function generateLicenseKey(): string {
  const out: string[] = [];
  const bytes = randomBytes(64);
  let i = 0;
  while (out.length < 20) {
    const b = bytes[i++];
    if (i >= bytes.length) throw new Error("rng exhausted");
    if (b >= 240) continue; // rejection sampling: 240 = 30 * 8, avoids modulo bias
    out.push(ALPHABET[b % 30]);
  }
  const s = out.join("");
  return `SMH-${s.slice(0, 5)}-${s.slice(5, 10)}-${s.slice(10, 15)}-${s.slice(15, 20)}`;
}

/** Hub-format keys are case-insensitive and tolerate whitespace; legacy tokens are used byte-for-byte (whitespace stripped only). */
export function normalizeKey(raw: string): string {
  const t = raw.replace(/\s+/g, "");
  return /^SMH-/i.test(t) ? t.toUpperCase() : t;
}

function key32(b64: string | undefined, name: string): Uint8Array {
  if (!b64) throw new HttpError(500, "server_misconfigured", `${name} is not set`);
  const k = b64Decode(b64);
  if (k.length !== 32) throw new HttpError(500, "server_misconfigured", `${name} must be 32 bytes`);
  return k;
}

export async function keyLookupHash(env: Env, normalizedKey: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", key32(env.HUB_KEY_PEPPER, "HUB_KEY_PEPPER"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, utf8(normalizedKey)));
}

export async function encryptSecret(env: Env, plaintext: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", key32(env.HUB_MASTER_KEY, "HUB_MASTER_KEY"), "AES-GCM", false, ["encrypt"]);
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, utf8(plaintext)));
  return `v1.${b64urlEncode(iv)}.${b64urlEncode(ct)}`;
}
export async function decryptSecret(env: Env, blob: string): Promise<string> {
  const [v, iv, ct] = blob.split(".");
  if (v !== "v1" || !iv || !ct) throw new HttpError(500, "corrupt_secret");
  const k = await crypto.subtle.importKey("raw", key32(env.HUB_MASTER_KEY, "HUB_MASTER_KEY"), "AES-GCM", false, ["decrypt"]);
  return fromUtf8(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64urlDecode(iv) }, k, b64urlDecode(ct)));
}

// ---------- passwords ----------
export async function hashPassword(password: string, saltB64: string, iterations: number): Promise<string> {
  const base = await crypto.subtle.importKey("raw", utf8(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: b64urlDecode(saltB64), iterations }, base, 256);
  return b64urlEncode(bits);
}

// ---------- ECDSA P-256 ----------
export async function importSpki(spkiB64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("spki", b64Decode(spkiB64), { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
}

/** DER ECDSA signature -> IEEE P1363 (r||s, 64 bytes) as WebCrypto expects. Returns null if malformed. */
export function derToRaw(der: Uint8Array): Uint8Array | null {
  let i = 0;
  if (der[i++] !== 0x30) return null;
  let len = der[i++];
  if (len & 0x80) { const n = len & 0x7f; if (n < 1 || n > 2) return null; len = 0; for (let k = 0; k < n; k++) len = (len << 8) | der[i++]; }
  if (len !== der.length - i) return null;
  const readInt = (): Uint8Array | null => {
    if (der[i++] !== 0x02) return null;
    const l = der[i++];
    if (l === undefined || i + l > der.length) return null;
    let v = der.slice(i, i + l); i += l;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    if (v.length > 32) return null;
    const out = new Uint8Array(32); out.set(v, 32 - v.length); return out;
  };
  const r = readInt(); const s = readInt();
  if (!r || !s || i !== der.length) return null;
  const raw = new Uint8Array(64); raw.set(r, 0); raw.set(s, 32); return raw;
}

export async function verifyEs256Raw(pub: CryptoKey, raw: Uint8Array, data: Uint8Array): Promise<boolean> {
  try { return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, raw, data); } catch { return false; }
}
export async function verifyEs256Der(pub: CryptoKey, der: Uint8Array, data: Uint8Array): Promise<boolean> {
  const raw = derToRaw(der);
  return raw ? verifyEs256Raw(pub, raw, data) : false;
}

// ---------- Hub signing (new licenses, offline certificates) ----------
let cachedSigner: { jwk: string; key: CryptoKey } | undefined;
async function signingKey(env: Env): Promise<CryptoKey> {
  if (!env.HUB_SIGNING_PRIVATE_JWK) throw new HttpError(500, "server_misconfigured", "HUB_SIGNING_PRIVATE_JWK is not set");
  if (cachedSigner?.jwk === env.HUB_SIGNING_PRIVATE_JWK) return cachedSigner.key;
  const key = await crypto.subtle.importKey("jwk", JSON.parse(env.HUB_SIGNING_PRIVATE_JWK), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  cachedSigner = { jwk: env.HUB_SIGNING_PRIVATE_JWK, key };
  return key;
}

/** Compact signed token: base64url(header).base64url(payload).base64url(sig P1363). Header carries alg + kid. */
export async function signToken(env: Env, payload: Record<string, unknown>, typ: string): Promise<string> {
  const header = { alg: "ES256", typ, kid: env.HUB_SIGNING_KID };
  const h = b64urlEncode(utf8(JSON.stringify(header)));
  const p = b64urlEncode(utf8(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await signingKey(env), utf8(`${h}.${p}`)));
  return `${h}.${p}.${b64urlEncode(sig)}`;
}

export async function generateSigningKeyPair(): Promise<{ privateJwk: JsonWebKey; publicSpkiB64: string; kid: string }> {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const privateJwk = (await crypto.subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey;
  const spki = new Uint8Array((await crypto.subtle.exportKey("spki", kp.publicKey)) as ArrayBuffer);
  const kid = hex(await sha256(spki)).slice(0, 8);
  return { privateJwk, publicSpkiB64: btoa(String.fromCharCode(...spki)), kid };
}
