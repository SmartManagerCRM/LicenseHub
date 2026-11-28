import type { Env } from "../env";
import { all, audit, logEvent, one, run, type Actor } from "../lib/db";
import { derToRaw, importSpki, keyLookupHash, normalizeKey, signToken, verifyEs256Raw } from "../lib/crypto";
import { hit, peek } from "../lib/ratelimit";
import { b64Decode, b64urlDecode, b64urlEncode, hex, HttpError, nowIso, randomBytes, sha256, sha256Hex, utf8 } from "../lib/util";
import { effectiveStatus, type LicenseRow } from "./licenses";

export type Op = "activate" | "verify" | "deactivate" | "transfer-request" | "transfer-claim";
const TS_WINDOW_SEC = 600;
const FAIL_WINDOW_SEC = 900, FAIL_LIMIT_PER_IP = 10;

export interface ClientRequest {
  key: string; product_id: string; device_public_key: string; ts: number; signature: string;
  label?: string; app_version?: string; transfer_code?: string;
}

/** Message the device signs with its (Android Keystore) private key. Binds operation, product, time and license key. */
export async function proofMessage(op: Op, productId: string, ts: number, normalizedKey: string, extra = ""): Promise<Uint8Array> {
  return utf8(`HUB-v1\n${op}\n${productId}\n${ts}\n${await sha256Hex(normalizedKey)}\n${extra}`);
}

export const deviceIdOf = async (spkiB64: string) => hex((await sha256(b64Decode(spkiB64)))).slice(0, 32);

const denied = (code: string, status: number, message: string) => new HttpError(status, code, message);
// Same response for "no such key" and "key belongs to another product": no enumeration, no product probing.
const INVALID = () => denied("invalid_license", 403, "License not valid for this product");

async function resolve(env: Env, op: Op, r: ClientRequest, ip: string, extra = "") {
  const productId = r.product_id, nkey = normalizeKey(r.key);
  if (Math.abs(Math.floor(Date.now() / 1000) - r.ts) > TS_WINDOW_SEC) throw denied("stale_request", 400, "Device clock is out of range");
  await hit(env.DB, `ip:${ip}`, 60, 120); // general per-IP limit
  if ((await peek(env.DB, `fail:${ip}`, FAIL_WINDOW_SEC)) >= FAIL_LIMIT_PER_IP) throw denied("rate_limited", 429, "Too many failed attempts. Try again later.");

  const fail = async (why: string, licenseId?: string | null) => {
    await hit(env.DB, `fail:${ip}`, FAIL_WINDOW_SEC, 1_000_000); // count; limit enforced above via peek
    await logEvent(env.DB, { licenseId, productId, event: `denied:${why}`, ipHash: ip });
  };

  const lic = await one<LicenseRow>(env.DB, "SELECT * FROM licenses WHERE key_hash = ?", await keyLookupHash(env, nkey));
  if (!lic || lic.product_id !== productId) { await fail(lic ? "product_mismatch" : "unknown_key", lic?.id); throw INVALID(); }

  // Proof of possession of the installation key: nothing is trusted from a plain client-side id.
  let pub: CryptoKey, candidates: Uint8Array[];
  try {
    pub = await importSpki(r.device_public_key);
    const sig = b64urlDecode(r.signature);
    // Raw r||s is exactly 64 bytes; ASN.1 DER (what Android's SHA256withECDSA emits) is variable length and starts with 0x30.
    // A raw signature can ALSO start with 0x30 (1 in 256), so the first byte alone is not a reliable discriminator: try every plausible reading.
    candidates = [];
    if (sig.length === 64) candidates.push(sig);
    if (sig[0] === 0x30) { const raw = derToRaw(sig); if (raw) candidates.push(raw); }
    if (!candidates.length) candidates.push(new Uint8Array(0));
  } catch { await fail("bad_device_key", lic.id); throw denied("invalid_request", 400, "Invalid device key or signature"); }
  const msg = await proofMessage(op, productId, r.ts, nkey, extra);
  let proofOk = false;
  for (const c of candidates) if (await verifyEs256Raw(pub, c, msg)) { proofOk = true; break; }
  if (!proofOk) { await fail("bad_proof", lic.id); throw denied("invalid_signature", 403, "Device proof invalid"); }
  const product = (await one<any>(env.DB, "SELECT * FROM products WHERE id = ?", productId))!;
  if (product.status !== "active") throw denied("product_inactive", 403, "Product is not active");
  return { lic, product, deviceId: await deviceIdOf(r.device_public_key), ip, nkey };
}

function assertUsable(lic: LicenseRow) {
  if (lic.status === "revoked") throw denied("license_revoked", 403, "License has been revoked");
  if (lic.status === "suspended") throw denied("license_suspended", 403, "License is suspended");
  if (effectiveStatus(lic) === "expired") throw denied("license_expired", 403, "License has expired");
}

/** Signed offline certificate. Lifetime certificates carry no end: temporary offline periods can never invalidate them. */
export async function issueCertificate(env: Env, lic: LicenseRow, product: any, deviceId: string, opts: { offlineAssisted?: boolean } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {
    lid: lic.id, pid: lic.product_id, did: deviceId, type: lic.license_type, iat: now, rev: lic.revision,
    offline: !!lic.offline_enabled && !!product.offline_support, devices: lic.max_devices,
  };
  if (lic.license_type !== "lifetime") {
    const exp = lic.expires_at ? Math.floor(Date.parse(lic.expires_at) / 1000) : null;
    // Offline grace for subscriptions: valid until the earlier of license end and (last online check + grace).
    const graceDays = payload.offline ? product.offline_grace_days : 3;
    const until = Math.min(exp ?? Infinity, now + graceDays * 86400);
    payload.exp = exp; payload.valid_until = until; payload.refresh_after = now + Math.max(1, Math.floor(graceDays / 2)) * 86400;
    if (opts.offlineAssisted) {
      // No phone-home exists for these installs: the certificate runs to the license end (renewal = a new certificate issued centrally).
      payload.offline_assisted = true; payload.offline = true;
      if (exp !== null) payload.valid_until = exp;
      delete payload.refresh_after;
    }
  } else if (opts.offlineAssisted) payload.offline_assisted = true;
  return { certificate: await signToken(env, payload, "SMH-CERT"), kid: env.HUB_SIGNING_KID };
}

const summary = (lic: LicenseRow) => ({ license_id: lic.id, license_type: lic.license_type, expires_at: lic.expires_at, max_devices: lic.max_devices });

export async function activate(env: Env, r: ClientRequest, ip: string) {
  const { lic, product, deviceId } = await resolve(env, "activate", r, ip);
  assertUsable(lic);
  const ts = nowIso();
  const existing = await one<any>(env.DB, "SELECT * FROM devices WHERE license_id = ? AND id = ?", lic.id, deviceId);
  if (existing?.status === "active") {
    await run(env.DB, "UPDATE devices SET last_verified_at = ?, app_version = COALESCE(?, app_version) WHERE id = ? AND license_id = ?", ts, r.app_version ?? null, deviceId, lic.id);
  } else {
    // Atomic limit check: the INSERT/UPDATE only happens if a slot is free (max_devices = 0 means unlimited legacy first-use).
    const res = await run(env.DB, "UPDATE licenses SET activation_count = activation_count + 1, updated_at = ? WHERE id = ? AND (max_devices = 0 OR activation_count < max_devices)", ts, lic.id);
    if (!res.meta.changes) {
      await logEvent(env.DB, { licenseId: lic.id, deviceId, productId: lic.product_id, event: "denied:device_limit", ipHash: ip });
      throw denied("device_limit_reached", 409, "Device limit reached. Deactivate another device or contact support.");
    }
    if (existing) await run(env.DB, "UPDATE devices SET status = 'active', activated_at = ?, last_verified_at = ?, deactivated_at = NULL, label = COALESCE(?, label), app_version = ? WHERE id = ? AND license_id = ?", ts, ts, r.label ?? null, r.app_version ?? null, deviceId, lic.id);
    else await run(env.DB, "INSERT INTO devices (id, license_id, product_id, public_key_spki_b64, label, app_version, status, activated_at, last_verified_at) VALUES (?,?,?,?,?,?, 'active', ?, ?)", deviceId, lic.id, lic.product_id, r.device_public_key, r.label ?? null, r.app_version ?? null, ts, ts);
  }
  await logEvent(env.DB, { licenseId: lic.id, deviceId, productId: lic.product_id, event: "activate", ipHash: ip });
  const fresh = (await one<LicenseRow>(env.DB, "SELECT * FROM licenses WHERE id = ?", lic.id))!;
  return { status: "active", device_id: deviceId, ...summary(fresh), ...(await issueCertificate(env, fresh, product, deviceId)) };
}

export async function verify(env: Env, r: ClientRequest, ip: string) {
  const { lic, product, deviceId } = await resolve(env, "verify", r, ip);
  const dev = await one<any>(env.DB, "SELECT status FROM devices WHERE license_id = ? AND id = ?", lic.id, deviceId);
  if (!dev || dev.status !== "active") throw denied("device_not_activated", 403, "This device is not activated for this license");
  assertUsable(lic);
  await run(env.DB, "UPDATE devices SET last_verified_at = ? WHERE id = ? AND license_id = ?", nowIso(), deviceId, lic.id);
  await logEvent(env.DB, { licenseId: lic.id, deviceId, productId: lic.product_id, event: "verify", ipHash: ip });
  return { status: "active", device_id: deviceId, ...summary(lic), ...(await issueCertificate(env, lic, product, deviceId)) };
}

export async function deactivate(env: Env, r: ClientRequest, ip: string) {
  const { lic, deviceId } = await resolve(env, "deactivate", r, ip);
  const res = await run(env.DB, "UPDATE devices SET status = 'deactivated', deactivated_at = ? WHERE license_id = ? AND id = ? AND status = 'active'", nowIso(), lic.id, deviceId);
  if (res.meta.changes) await run(env.DB, "UPDATE licenses SET activation_count = MAX(activation_count - 1, 0), updated_at = ? WHERE id = ?", nowIso(), lic.id);
  await logEvent(env.DB, { licenseId: lic.id, deviceId, productId: lic.product_id, event: "deactivate", ipHash: ip });
  return { status: "deactivated", device_id: deviceId };
}

/** Customer-initiated move to a new phone. Step 1 (old device, proof required): get a short single-use code. */
export async function transferRequest(env: Env, r: ClientRequest, ip: string) {
  const { lic, deviceId } = await resolve(env, "transfer-request", r, ip);
  assertUsable(lic);
  const dev = await one<any>(env.DB, "SELECT status FROM devices WHERE license_id = ? AND id = ?", lic.id, deviceId);
  if (!dev || dev.status !== "active") throw denied("device_not_activated", 403, "Only an activated device can start a transfer");
  const raw = Array.from(randomBytes(12), (b) => "ABCDEFGHJKMNPQRSTVWXYZ23456789"[b % 30]).join("");
  const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
  await run(env.DB, "DELETE FROM transfer_codes WHERE license_id = ? AND used_at IS NULL", lic.id); // one open code per license
  await run(env.DB, "INSERT INTO transfer_codes (code_hash, license_id, from_device_id, created_at, expires_at) VALUES (?,?,?,?,?)",
    await keyLookupHash(env, `transfer:${code}`), lic.id, deviceId, nowIso(), new Date(Date.now() + 24 * 3600_000).toISOString());
  await logEvent(env.DB, { licenseId: lic.id, deviceId, productId: lic.product_id, event: "transfer_request", ipHash: ip });
  return { transfer_code: code, expires_in_seconds: 86400 };
}

/** Step 2 (new device, proof required): consume the code; the old device is released, the new one activated, net device count unchanged. */
export async function transferClaim(env: Env, r: ClientRequest, ip: string) {
  if (!r.transfer_code) throw denied("invalid_request", 400, "transfer_code is required");
  const code = r.transfer_code.toUpperCase().replace(/\s+/g, "");
  const { lic, product, deviceId } = await resolve(env, "transfer-claim", r, ip, code);
  assertUsable(lic);
  const row = await one<any>(env.DB, "SELECT * FROM transfer_codes WHERE code_hash = ?", await keyLookupHash(env, `transfer:${code}`));
  if (!row || row.license_id !== lic.id || row.used_at || row.expires_at < nowIso()) {
    await hit(env.DB, `fail:${ip}`, FAIL_WINDOW_SEC, 1_000_000);
    await logEvent(env.DB, { licenseId: lic.id, deviceId, productId: lic.product_id, event: "denied:bad_transfer_code", ipHash: ip });
    throw denied("invalid_transfer_code", 403, "Transfer code is invalid, used or expired");
  }
  const ts = nowIso();
  const claimed = await run(env.DB, "UPDATE transfer_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL", ts, row.code_hash);
  if (!claimed.meta.changes) throw denied("invalid_transfer_code", 403, "Transfer code is invalid, used or expired");
  const stmts = [
    env.DB.prepare("UPDATE devices SET status = 'transferred', deactivated_at = ? WHERE license_id = ? AND id = ? AND status = 'active'").bind(ts, lic.id, row.from_device_id),
  ];
  const had = await one<any>(env.DB, "SELECT status FROM devices WHERE license_id = ? AND id = ?", lic.id, deviceId);
  if (had) stmts.push(env.DB.prepare("UPDATE devices SET status = 'active', activated_at = ?, last_verified_at = ?, deactivated_at = NULL WHERE license_id = ? AND id = ?").bind(ts, ts, lic.id, deviceId));
  else stmts.push(env.DB.prepare("INSERT INTO devices (id, license_id, product_id, public_key_spki_b64, label, app_version, status, activated_at, last_verified_at) VALUES (?,?,?,?,?,?, 'active', ?, ?)").bind(deviceId, lic.id, lic.product_id, r.device_public_key, r.label ?? null, r.app_version ?? null, ts, ts));
  stmts.push(env.DB.prepare("UPDATE licenses SET activation_count = (SELECT COUNT(*) FROM devices WHERE license_id = ? AND status = 'active'), updated_at = ? WHERE id = ?").bind(lic.id, ts, lic.id));
  await env.DB.batch(stmts);
  await logEvent(env.DB, { licenseId: lic.id, deviceId, productId: lic.product_id, event: "transfer_claim", detail: { from: row.from_device_id }, ipHash: ip });
  const fresh = (await one<LicenseRow>(env.DB, "SELECT * FROM licenses WHERE id = ?", lic.id))!;
  return { status: "active", device_id: deviceId, ...summary(fresh), ...(await issueCertificate(env, fresh, product, deviceId)) };
}

/** Non-sensitive status lookup (no device proof). Same generic error for unknown key and product mismatch; failures count toward the brute-force limit. */
export async function status(env: Env, key: string, productId: string, ip: string) {
  await hit(env.DB, `ip:${ip}`, 60, 120);
  if ((await peek(env.DB, `fail:${ip}`, FAIL_WINDOW_SEC)) >= FAIL_LIMIT_PER_IP) throw denied("rate_limited", 429, "Too many failed attempts. Try again later.");
  const lic = await one<LicenseRow>(env.DB, "SELECT * FROM licenses WHERE key_hash = ?", await keyLookupHash(env, normalizeKey(key)));
  if (!lic || lic.product_id !== productId) {
    await hit(env.DB, `fail:${ip}`, FAIL_WINDOW_SEC, 1_000_000);
    await logEvent(env.DB, { licenseId: lic?.id, productId, event: "denied:status_lookup", ipHash: ip });
    throw INVALID();
  }
  return { license_id: lic.id, status: effectiveStatus(lic), license_type: lic.license_type, expires_at: lic.expires_at, devices_used: lic.activation_count, max_devices: lic.max_devices };
}

// ---- admin-side device operations ----
export async function listDevices(env: Env, licenseId: string) {
  return all(env.DB, "SELECT id, license_id, product_id, label, app_version, status, activated_at, last_verified_at, deactivated_at FROM devices WHERE license_id = ? ORDER BY activated_at DESC", licenseId);
}


// ---------------------------------------------------------------- assisted offline activation (apps that have no internet permission)
export const REQUEST_PREFIX = "SMH-ACT1";
/** WhatsApp-shoot already shows `WSR1.<key>.<checksum>` (identical layout and checksum), so its customers need no new screen. */
const ACCEPTED_REQUEST_PREFIXES = [REQUEST_PREFIX, "WSR1"];

/** Request code shown by the app: SMH-ACT1.<b64url SPKI>.<6-char checksum>. Contains only a PUBLIC key. */
export async function encodeActivationRequest(spkiB64: string): Promise<string> {
  const spki = b64Decode(spkiB64);
  return `${REQUEST_PREFIX}.${b64urlEncode(spki)}.${b64urlEncode(await sha256(spki)).slice(0, 6)}`;
}
export async function decodeActivationRequest(code: string): Promise<{ spkiB64: string; deviceId: string }> {
  const parts = code.replace(/\s+/g, "").split(".");
  const bad = () => new HttpError(400, "invalid_request", "Invalid activation request code");
  if (parts.length !== 3 || !ACCEPTED_REQUEST_PREFIXES.includes(parts[0])) throw bad();
  let spki: Uint8Array;
  try { spki = b64urlDecode(parts[1]); } catch { throw bad(); }
  if (b64urlEncode(await sha256(spki)).slice(0, 6) !== parts[2]) throw bad(); // catches typos / truncated copy-paste
  const spkiB64 = btoa(String.fromCharCode(...spki));
  try { await importSpki(spkiB64); } catch { throw bad(); }
  return { spkiB64, deviceId: await deviceIdOf(spkiB64) };
}

/**
 * Owner-side activation for a device that cannot reach the Hub. The owner verifies the customer, pastes the request code, and receives a certificate
 * bound to that device key. Counts against the device limit exactly like an online activation; re-issuing for the same device (renewal) is free.
 */
export async function issueOfflineCertificate(env: Env, actor: Actor, licenseId: string, requestCode: string, reason?: string) {
  const lic = await one<LicenseRow>(env.DB, "SELECT * FROM licenses WHERE id = ?", licenseId);
  if (!lic) throw new HttpError(404, "license_not_found");
  assertUsable(lic);
  const product = (await one<any>(env.DB, "SELECT * FROM products WHERE id = ?", lic.product_id))!;
  if (product.status !== "active") throw new HttpError(409, "product_inactive");
  const { spkiB64, deviceId } = await decodeActivationRequest(requestCode);
  const ts = nowIso();
  const existing = await one<any>(env.DB, "SELECT status FROM devices WHERE license_id = ? AND id = ?", licenseId, deviceId);
  if (existing?.status !== "active") {
    const res = await run(env.DB, "UPDATE licenses SET activation_count = activation_count + 1, updated_at = ? WHERE id = ? AND (max_devices = 0 OR activation_count < max_devices)", ts, licenseId);
    if (!res.meta.changes) throw new HttpError(409, "device_limit_reached", "Device limit reached. Release the old device first (the customer's previous phone), then issue again.");
    if (existing) await run(env.DB, "UPDATE devices SET status = 'active', activated_at = ?, last_verified_at = ?, deactivated_at = NULL, label = 'offline-assisted' WHERE license_id = ? AND id = ?", ts, ts, licenseId, deviceId);
    else await run(env.DB, "INSERT INTO devices (id, license_id, product_id, public_key_spki_b64, label, status, activated_at, last_verified_at) VALUES (?,?,?,?, 'offline-assisted', 'active', ?, ?)", deviceId, licenseId, lic.product_id, spkiB64, ts, ts);
  }
  await audit(env.DB, actor, "license.offline_certificate", "license", licenseId, { deviceId, reason, reissue: existing?.status === "active" });
  await logEvent(env.DB, { licenseId, deviceId, productId: lic.product_id, event: "admin_offline_certificate", detail: { by: actor.email, reason } });
  const fresh = (await one<LicenseRow>(env.DB, "SELECT * FROM licenses WHERE id = ?", licenseId))!;
  return { device_id: deviceId, ...(await issueCertificate(env, fresh, product, deviceId, { offlineAssisted: true })), expires_at: fresh.expires_at };
}
