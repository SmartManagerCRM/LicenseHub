import type { Env } from "../env";
import { all, audit, logEvent, one, run, type Actor } from "../lib/db";
import { decryptSecret, encryptSecret, generateLicenseKey, keyLookupHash, normalizeKey } from "../lib/crypto";
import { HttpError, newId, nowIso } from "../lib/util";

export type LicenseType = "lifetime" | "monthly" | "annual" | "trial" | "term";
export const CREATABLE_TYPES = ["lifetime", "monthly", "annual", "trial"] as const;

export interface LicenseRow {
  id: string; key_hash: string; key_hint: string; key_enc: string; product_id: string; customer_id: string | null;
  license_type: LicenseType; status: "active" | "suspended" | "revoked" | "expired"; max_devices: number; activation_count: number;
  offline_enabled: number; cloud_enabled: number; issued_at: string; starts_at: string | null; expires_at: string | null; revision: number;
  source: string; is_legacy: number; legacy_format: string | null; legacy_payload: string | null; migration_status: string;
  imported_at: string | null; notes: string | null; created_at: string; updated_at: string;
}

export function addMonths(d: Date, n: number): Date {
  const r = new Date(d.getTime());
  const day = r.getUTCDate();
  r.setUTCDate(1); r.setUTCMonth(r.getUTCMonth() + n);
  const last = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, last));
  return r;
}

export function periodEnd(type: LicenseType, from: Date, trialDays = 14): string | null {
  switch (type) {
    case "lifetime": return null;
    case "monthly": return addMonths(from, 1).toISOString();
    case "annual": return addMonths(from, 12).toISOString();
    case "trial": return new Date(from.getTime() + trialDays * 86400_000).toISOString();
    default: throw new HttpError(400, "invalid_request", "this type needs an explicit expiry");
  }
}

/** Lifetime licenses never expire; others expire when their end date passes. */
export function effectiveStatus(l: Pick<LicenseRow, "status" | "expires_at" | "license_type">, now = nowIso()): LicenseRow["status"] {
  if (l.status === "active" && l.license_type !== "lifetime" && l.expires_at && l.expires_at < now) return "expired";
  return l.status;
}

/** Public/admin view: never contains the key or its ciphertext. */
export function view(l: LicenseRow) {
  return {
    id: l.id, key_hint: `••••${l.key_hint}`, product_id: l.product_id, customer_id: l.customer_id, license_type: l.license_type,
    status: effectiveStatus(l), stored_status: l.status, max_devices: l.max_devices, activation_count: l.activation_count,
    offline_enabled: !!l.offline_enabled, cloud_enabled: !!l.cloud_enabled, issued_at: l.issued_at, starts_at: l.starts_at,
    expires_at: l.expires_at, revision: l.revision, source: l.source, is_legacy: !!l.is_legacy, legacy_format: l.legacy_format,
    migration_status: l.migration_status, imported_at: l.imported_at, notes: l.notes, created_at: l.created_at, updated_at: l.updated_at,
  };
}

export async function getLicense(env: Env, id: string): Promise<LicenseRow> {
  const l = await one<LicenseRow>(env.DB, "SELECT * FROM licenses WHERE id = ?", id);
  if (!l) throw new HttpError(404, "license_not_found");
  return l;
}

export interface CreateInput {
  productId: string; customerId?: string | null; type?: LicenseType; maxDevices?: number; expiresAt?: string | null;
  offline?: boolean; cloud?: boolean; notes?: string | null; trialDays?: number;
}

export async function createLicense(env: Env, actor: Actor, input: CreateInput): Promise<{ license: ReturnType<typeof view>; key: string }> {
  const product = await one<any>(env.DB, "SELECT * FROM products WHERE id = ?", input.productId);
  if (!product) throw new HttpError(404, "product_not_found");
  if (product.status !== "active") throw new HttpError(409, "product_inactive", "Product is not active");
  if (input.customerId && !(await one(env.DB, "SELECT id FROM customers WHERE id = ?", input.customerId))) throw new HttpError(404, "customer_not_found");

  const type = (input.type ?? product.default_license_type) as LicenseType;
  if (!(CREATABLE_TYPES as readonly string[]).includes(type)) throw new HttpError(400, "invalid_request", "unsupported license type");
  const now = new Date();
  let expiresAt: string | null;
  if (type === "lifetime") {
    if (input.expiresAt) throw new HttpError(400, "invalid_request", "a lifetime license cannot have an expiry date");
    expiresAt = null;
  } else {
    expiresAt = input.expiresAt ?? periodEnd(type, now, input.trialDays);
    if (!expiresAt || Number.isNaN(Date.parse(expiresAt))) throw new HttpError(400, "invalid_request", "invalid expiry");
    if (expiresAt <= now.toISOString()) throw new HttpError(400, "invalid_request", "expiry must be in the future");
  }
  const maxDevices = input.maxDevices ?? product.max_devices;
  if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 1000) throw new HttpError(400, "invalid_request", "max_devices must be 1..1000");

  const key = generateLicenseKey();
  const id = newId();
  const ts = nowIso();
  await run(env.DB,
    `INSERT INTO licenses (id, key_hash, key_hint, key_enc, product_id, customer_id, license_type, status, max_devices, activation_count,
       offline_enabled, cloud_enabled, issued_at, expires_at, revision, source, is_legacy, migration_status, notes, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,'active',?,0,?,?,?,?,1,'hub',0,'native',?,?,?)`,
    id, await keyLookupHash(env, normalizeKey(key)), key.slice(-4), await encryptSecret(env, normalizeKey(key)), input.productId, input.customerId ?? null, type,
    maxDevices, (input.offline ?? !!product.offline_support) ? 1 : 0, (input.cloud ?? true) ? 1 : 0, ts, expiresAt, input.notes ?? null, ts, ts);
  await audit(env.DB, actor, "license.create", "license", id, { product: input.productId, type, maxDevices, expiresAt });
  return { license: view(await getLicense(env, id)), key };
}

export async function createBulk(env: Env, actor: Actor, input: CreateInput, count: number) {
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new HttpError(400, "invalid_request", "count must be 1..100");
  const out: { id: string; key: string }[] = [];
  for (let i = 0; i < count; i++) { const r = await createLicense(env, actor, input); out.push({ id: r.license.id, key: r.key }); }
  await audit(env.DB, actor, "license.bulk_create", "product", input.productId, { count });
  return out;
}

export interface ListFilter { q?: string; product?: string; customer?: string; status?: string; type?: string; legacy?: boolean; limit?: number; offset?: number }

function whereFor(f: ListFilter, now: string): { sql: string; args: unknown[] } {
  const w: string[] = []; const a: unknown[] = [];
  if (f.product) { w.push("l.product_id = ?"); a.push(f.product); }
  if (f.customer) { w.push("l.customer_id = ?"); a.push(f.customer); }
  if (f.type) { w.push("l.license_type = ?"); a.push(f.type); }
  if (f.legacy !== undefined) { w.push("l.is_legacy = ?"); a.push(f.legacy ? 1 : 0); }
  if (f.status === "expired") { w.push("((l.status = 'expired') OR (l.status = 'active' AND l.license_type <> 'lifetime' AND l.expires_at < ?))"); a.push(now); }
  else if (f.status === "active") { w.push("l.status = 'active' AND (l.license_type = 'lifetime' OR l.expires_at IS NULL OR l.expires_at >= ?)"); a.push(now); }
  else if (f.status) { w.push("l.status = ?"); a.push(f.status); }
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (c) => "\\" + c)}%`;
    w.push("(l.id LIKE ? ESCAPE '\\' OR l.key_hint = ? OR c.name LIKE ? ESCAPE '\\' OR c.reference LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\')");
    a.push(like, f.q.slice(-4).toUpperCase(), like, like, like);
  }
  return { sql: w.length ? "WHERE " + w.join(" AND ") : "", args: a };
}

export async function listLicenses(env: Env, f: ListFilter) {
  const now = nowIso();
  const { sql, args } = whereFor(f, now);
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200), offset = Math.max(f.offset ?? 0, 0);
  const rows = await all<LicenseRow & { customer_name: string | null }>(env.DB,
    `SELECT l.*, c.name AS customer_name FROM licenses l LEFT JOIN customers c ON c.id = l.customer_id ${sql} ORDER BY l.created_at DESC, l.id LIMIT ? OFFSET ?`, ...args, limit, offset);
  const total = (await one<{ n: number }>(env.DB, `SELECT COUNT(*) n FROM licenses l LEFT JOIN customers c ON c.id = l.customer_id ${sql}`, ...args))?.n ?? 0;
  return { total, items: rows.map((r) => ({ ...view(r), customer_name: r.customer_name })) };
}

async function setStatus(env: Env, actor: Actor, id: string, to: "active" | "suspended" | "revoked", action: string, reason?: string) {
  const l = await getLicense(env, id);
  if (l.status === "revoked") throw new HttpError(409, "license_revoked", "A revoked license is final and cannot be changed");
  if (to === "active" && l.status !== "suspended") throw new HttpError(409, "invalid_state", "Only suspended licenses can be reinstated");
  if (to === "suspended" && l.status !== "active") throw new HttpError(409, "invalid_state", "Only active licenses can be suspended");
  await run(env.DB, "UPDATE licenses SET status = ?, updated_at = ? WHERE id = ?", to, nowIso(), id);
  await audit(env.DB, actor, action, "license", id, { from: l.status, to, reason });
  await logEvent(env.DB, { licenseId: id, event: `admin_${to}`, detail: { by: actor.email, reason } });
  return view(await getLicense(env, id));
}
export const suspendLicense = (e: Env, a: Actor, id: string, reason?: string) => setStatus(e, a, id, "suspended", "license.suspend", reason);
export const reinstateLicense = (e: Env, a: Actor, id: string, reason?: string) => setStatus(e, a, id, "active", "license.reinstate", reason);
export const revokeLicense = (e: Env, a: Actor, id: string, reason?: string) => setStatus(e, a, id, "revoked", "license.revoke", reason);

/** Renew: extends a non-lifetime license. Never shortens, never touches device activations. */
export async function renewLicense(env: Env, actor: Actor, id: string, opts: { expiresAt?: string; months?: number }) {
  const l = await getLicense(env, id);
  if (l.status === "revoked") throw new HttpError(409, "license_revoked");
  if (l.license_type === "lifetime") throw new HttpError(409, "invalid_state", "A lifetime license cannot be renewed");
  const now = nowIso();
  const base = l.expires_at && l.expires_at > now ? new Date(l.expires_at) : new Date();
  let next: string;
  if (opts.expiresAt) next = new Date(opts.expiresAt).toISOString();
  else {
    const months = opts.months ?? (l.license_type === "annual" ? 12 : l.license_type === "trial" ? 1 : 1);
    next = addMonths(base, months).toISOString();
  }
  if (Number.isNaN(Date.parse(next))) throw new HttpError(400, "invalid_request", "invalid expiry");
  if (l.expires_at && next <= l.expires_at) throw new HttpError(400, "invalid_request", "renewal must extend the current expiry");
  await run(env.DB, "UPDATE licenses SET expires_at = ?, revision = revision + 1, status = CASE WHEN status = 'expired' THEN 'active' ELSE status END, updated_at = ? WHERE id = ?", next, now, id);
  await audit(env.DB, actor, "license.renew", "license", id, { from: l.expires_at, to: next });
  return view(await getLicense(env, id));
}

/** Administrative ownership transfer to another customer. Devices are kept unless resetDevices is set. */
export async function transferLicense(env: Env, actor: Actor, id: string, toCustomerId: string, resetDevices = false) {
  const l = await getLicense(env, id);
  if (l.status === "revoked") throw new HttpError(409, "license_revoked");
  if (!(await one(env.DB, "SELECT id FROM customers WHERE id = ?", toCustomerId))) throw new HttpError(404, "customer_not_found");
  const ts = nowIso();
  const stmts = [env.DB.prepare("UPDATE licenses SET customer_id = ?, updated_at = ? WHERE id = ?").bind(toCustomerId, ts, id)];
  if (resetDevices) {
    stmts.push(env.DB.prepare("UPDATE devices SET status = 'transferred', deactivated_at = ? WHERE license_id = ? AND status = 'active'").bind(ts, id));
    stmts.push(env.DB.prepare("UPDATE licenses SET activation_count = 0 WHERE id = ?").bind(id));
  }
  await env.DB.batch(stmts);
  await audit(env.DB, actor, "license.transfer", "license", id, { from: l.customer_id, to: toCustomerId, resetDevices });
  return view(await getLicense(env, id));
}

export async function updateLicenseLimits(env: Env, actor: Actor, id: string, maxDevices: number, notes?: string) {
  const l = await getLicense(env, id);
  if (!Number.isInteger(maxDevices) || maxDevices < 0 || maxDevices > 1000) throw new HttpError(400, "invalid_request", "max_devices must be 0..1000");
  if (l.is_legacy && maxDevices !== l.max_devices) {
    // Changing a legacy activation limit changes the customer's entitlement: allowed only deliberately, always audited.
  }
  await run(env.DB, "UPDATE licenses SET max_devices = ?, notes = COALESCE(?, notes), updated_at = ? WHERE id = ?", maxDevices, notes ?? null, nowIso(), id);
  await audit(env.DB, actor, "license.update_limits", "license", id, { from: l.max_devices, to: maxDevices, legacy: !!l.is_legacy });
  return view(await getLicense(env, id));
}

export async function revealKey(env: Env, actor: Actor, id: string): Promise<string> {
  const l = await getLicense(env, id);
  await audit(env.DB, actor, "license.reveal_key", "license", id);
  return decryptSecret(env, l.key_enc);
}

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralize spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV export. Keys are never exported, only the masked hint. */
export async function exportCsv(env: Env, actor: Actor, f: ListFilter): Promise<string> {
  const cols = ["id", "key_hint", "product_id", "customer_name", "license_type", "status", "max_devices", "activation_count", "issued_at", "expires_at", "source", "is_legacy", "migration_status"];
  const lines = [cols.join(",")];
  for (let offset = 0; ; offset += 200) {
    const { items } = await listLicenses(env, { ...f, limit: 200, offset });
    for (const it of items) lines.push(cols.map((c) => csvCell((it as any)[c])).join(","));
    if (items.length < 200) break;
  }
  await audit(env.DB, actor, "license.export", "license", null, { filter: f, rows: lines.length - 1 });
  return lines.join("\r\n") + "\r\n";
}
