import type { Env } from "../env";
import { all, audit, logEvent, one, run, type Actor } from "../lib/db";
import { HttpError, newId, nowIso, safeJson } from "../lib/util";
import { effectiveStatus } from "./licenses";

// ---------------- products ----------------
export interface ProductInput {
  id: string; code?: string | null; name: string; android_package?: string | null; domain?: string | null; app_type: string;
  license_policy?: string; default_license_type?: string; max_devices?: number; offline_support?: boolean; offline_grace_days?: number;
  activation_requirements?: Record<string, unknown>; legacy_formats?: string[];
}

export async function createProduct(env: Env, actor: Actor, p: ProductInput) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,99}$/.test(p.id)) throw new HttpError(400, "invalid_request", "product id must be 3-100 chars: letters, digits, . _ -");
  if (await one(env.DB, "SELECT id FROM products WHERE id = ?", p.id)) throw new HttpError(409, "product_exists");
  if (p.code && (await one(env.DB, "SELECT id FROM products WHERE code = ?", p.code))) throw new HttpError(409, "code_in_use");
  await run(env.DB, `INSERT INTO products (id, code, name, android_package, domain, app_type, license_policy, default_license_type, max_devices, offline_support,
      offline_grace_days, activation_requirements, legacy_formats, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'active',?)`,
    p.id, p.code ?? null, p.name, p.android_package ?? null, p.domain ?? null, p.app_type, p.license_policy ?? "device-bound", p.default_license_type ?? "lifetime",
    p.max_devices ?? 1, p.offline_support ? 1 : 0, p.offline_grace_days ?? 14, JSON.stringify(p.activation_requirements ?? {}), JSON.stringify(p.legacy_formats ?? []), nowIso());
  await audit(env.DB, actor, "product.create", "product", p.id, { name: p.name });
  return getProduct(env, p.id);
}

export async function getProduct(env: Env, id: string) {
  const p = await one<any>(env.DB, "SELECT * FROM products WHERE id = ?", id);
  if (!p) throw new HttpError(404, "product_not_found");
  return { ...p, offline_support: !!p.offline_support, activation_requirements: safeJson(p.activation_requirements, {}), legacy_formats: safeJson(p.legacy_formats, []) };
}

export async function listProducts(env: Env) {
  const rows = await all<any>(env.DB, `SELECT p.*, (SELECT COUNT(*) FROM licenses l WHERE l.product_id = p.id) AS license_count FROM products p ORDER BY p.created_at`);
  return rows.map((p) => ({ ...p, offline_support: !!p.offline_support, activation_requirements: safeJson(p.activation_requirements, {}), legacy_formats: safeJson(p.legacy_formats, []) }));
}

const EDITABLE = ["name", "code", "android_package", "domain", "app_type", "license_policy", "default_license_type", "max_devices", "offline_grace_days", "status"] as const;
export async function updateProduct(env: Env, actor: Actor, id: string, patch: Record<string, unknown>) {
  await getProduct(env, id);
  const sets: string[] = [], args: unknown[] = [];
  for (const k of EDITABLE) if (k in patch) { sets.push(`${k} = ?`); args.push(patch[k]); }
  if ("offline_support" in patch) { sets.push("offline_support = ?"); args.push(patch.offline_support ? 1 : 0); }
  if ("activation_requirements" in patch) { sets.push("activation_requirements = ?"); args.push(JSON.stringify(patch.activation_requirements ?? {})); }
  if ("legacy_formats" in patch) { sets.push("legacy_formats = ?"); args.push(JSON.stringify(patch.legacy_formats ?? [])); }
  if (!sets.length) throw new HttpError(400, "invalid_request", "nothing to update");
  // Product id is immutable by design: licenses are permanently associated with it.
  try { await run(env.DB, `UPDATE products SET ${sets.join(", ")} WHERE id = ?`, ...args, id); }
  catch { throw new HttpError(400, "invalid_request", "invalid product values"); }
  await audit(env.DB, actor, "product.update", "product", id, patch);
  return getProduct(env, id);
}

// ---------------- legacy public keys (PUBLIC only) ----------------
export async function addLegacyKey(env: Env, actor: Actor, productId: string, format: string, label: string, spkiB64: string) {
  await getProduct(env, productId);
  const { importSpki } = await import("../lib/crypto");
  try { await importSpki(spkiB64); } catch {
    // RSA keys (video funnel) are validated by the adapter at import time; accept any well-formed SPKI base64 here.
    if (!/^[A-Za-z0-9+/_=-]{80,}$/.test(spkiB64)) throw new HttpError(400, "invalid_request", "not a base64 SPKI public key");
  }
  const id = newId();
  try { await run(env.DB, "INSERT INTO legacy_public_keys (id, product_id, format, label, public_key_spki_b64, created_at) VALUES (?,?,?,?,?,?)", id, productId, format, label, spkiB64, nowIso()); }
  catch { throw new HttpError(409, "key_exists"); }
  await audit(env.DB, actor, "legacy_key.add", "product", productId, { format, label });
  return { id };
}
export const listLegacyKeys = (env: Env, productId: string) => all(env.DB, "SELECT id, product_id, format, label, created_at FROM legacy_public_keys WHERE product_id = ?", productId);

// ---------------- customers ----------------
export async function createCustomer(env: Env, actor: Actor, c: { name: string; email?: string; phone?: string; reference?: string; notes?: string }) {
  const id = newId();
  await run(env.DB, "INSERT INTO customers (id, name, email, phone, reference, notes, source, created_at) VALUES (?,?,?,?,?,?,'hub',?)", id, c.name, c.email ?? null, c.phone ?? null, c.reference ?? null, c.notes ?? null, nowIso());
  await audit(env.DB, actor, "customer.create", "customer", id, { name: c.name });
  return one(env.DB, "SELECT * FROM customers WHERE id = ?", id);
}
export async function updateCustomer(env: Env, actor: Actor, id: string, c: Record<string, unknown>) {
  if (!(await one(env.DB, "SELECT id FROM customers WHERE id = ?", id))) throw new HttpError(404, "customer_not_found");
  const keys = ["name", "email", "phone", "reference", "notes"].filter((k) => k in c);
  if (!keys.length) throw new HttpError(400, "invalid_request", "nothing to update");
  await run(env.DB, `UPDATE customers SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, ...keys.map((k) => c[k] ?? null), id);
  await audit(env.DB, actor, "customer.update", "customer", id, { fields: keys });
  return one(env.DB, "SELECT * FROM customers WHERE id = ?", id);
}
export async function listCustomers(env: Env, q: string | undefined, limit = 50, offset = 0) {
  const like = q ? `%${q.replace(/[%_\\]/g, (m) => "\\" + m)}%` : null;
  const where = like ? "WHERE name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR reference LIKE ? ESCAPE '\\'" : "";
  const args = like ? [like, like, like] : [];
  return all(env.DB, `SELECT c.*, (SELECT COUNT(*) FROM licenses l WHERE l.customer_id = c.id) AS license_count FROM customers c ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`, ...args, Math.min(limit, 200), offset);
}
/** Customer profile: purchased products, license history and device activations. */
export async function customerProfile(env: Env, id: string) {
  const customer = await one<any>(env.DB, "SELECT * FROM customers WHERE id = ?", id);
  if (!customer) throw new HttpError(404, "customer_not_found");
  const licenses = await all<any>(env.DB, `SELECT l.id, l.key_hint, l.product_id, p.name AS product_name, l.license_type, l.status, l.expires_at, l.issued_at, l.max_devices, l.activation_count, l.is_legacy, l.license_type AS t
     FROM licenses l JOIN products p ON p.id = l.product_id WHERE l.customer_id = ? ORDER BY l.issued_at DESC`, id);
  const devices = await all(env.DB, `SELECT d.id, d.license_id, d.label, d.status, d.activated_at, d.last_verified_at FROM devices d JOIN licenses l ON l.id = d.license_id WHERE l.customer_id = ? ORDER BY d.activated_at DESC`, id);
  return { customer, licenses: licenses.map((l) => ({ ...l, key_hint: `••••${l.key_hint}`, status: effectiveStatus(l) })), devices };
}

// ---------------- device administration (resolve problems without touching the license) ----------------
export async function adminDeactivateDevice(env: Env, actor: Actor, deviceId: string, licenseId: string, reason?: string) {
  const d = await one<any>(env.DB, "SELECT * FROM devices WHERE id = ? AND license_id = ?", deviceId, licenseId);
  if (!d) throw new HttpError(404, "device_not_found");
  if (d.status === "active") {
    const ts = nowIso();
    await env.DB.batch([
      env.DB.prepare("UPDATE devices SET status = 'deactivated', deactivated_at = ? WHERE id = ? AND license_id = ?").bind(ts, deviceId, licenseId),
      env.DB.prepare("UPDATE licenses SET activation_count = MAX(activation_count - 1, 0), updated_at = ? WHERE id = ?").bind(ts, licenseId),
    ]);
  }
  await audit(env.DB, actor, "device.deactivate", "device", deviceId, { licenseId, reason });
  await logEvent(env.DB, { licenseId, deviceId, event: "admin_deactivate", detail: { by: actor.email, reason } });
}

// ---------------- dashboard & audit ----------------
export async function dashboard(env: Env) {
  const now = nowIso();
  const n = async (sql: string, ...a: unknown[]) => (await one<{ n: number }>(env.DB, sql, ...a))?.n ?? 0;
  return {
    products: await n("SELECT COUNT(*) n FROM products"),
    licenses: await n("SELECT COUNT(*) n FROM licenses"),
    active: await n("SELECT COUNT(*) n FROM licenses WHERE status = 'active' AND (license_type = 'lifetime' OR expires_at IS NULL OR expires_at >= ?)", now),
    expired: await n("SELECT COUNT(*) n FROM licenses WHERE status = 'expired' OR (status = 'active' AND license_type <> 'lifetime' AND expires_at < ?)", now),
    suspended: await n("SELECT COUNT(*) n FROM licenses WHERE status = 'suspended'"),
    revoked: await n("SELECT COUNT(*) n FROM licenses WHERE status = 'revoked'"),
    legacy: await n("SELECT COUNT(*) n FROM licenses WHERE is_legacy = 1"),
    activations: await n("SELECT COUNT(*) n FROM devices WHERE status = 'active'"),
    recent_licenses: await all(env.DB, `SELECT l.id, l.key_hint, l.product_id, l.license_type, l.issued_at, c.name AS customer_name FROM licenses l LEFT JOIN customers c ON c.id = l.customer_id ORDER BY l.created_at DESC LIMIT 8`),
    recent_devices: await all(env.DB, "SELECT id, license_id, product_id, label, activated_at FROM devices ORDER BY activated_at DESC LIMIT 8"),
  };
}

export async function listAudit(env: Env, f: { kind?: string; limit?: number; offset?: number }) {
  const limit = Math.min(f.limit ?? 100, 500), offset = f.offset ?? 0;
  if (f.kind === "activations") return all(env.DB, "SELECT * FROM activation_events ORDER BY created_at DESC LIMIT ? OFFSET ?", limit, offset);
  const where = f.kind === "migration" ? "WHERE action LIKE 'migration.%' OR action LIKE 'legacy_key.%'" : f.kind === "license" ? "WHERE action LIKE 'license.%'" : "";
  return all(env.DB, `SELECT * FROM audit_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`, limit, offset);
}
