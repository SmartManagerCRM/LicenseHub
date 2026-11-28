import type { Env } from "../env";
import { all, audit, one, run, type Actor } from "../lib/db";
import { decryptSecret, encryptSecret, keyLookupHash, normalizeKey } from "../lib/crypto";
import { HttpError, newId, nowIso, sha256Hex } from "../lib/util";
import { ADAPTERS, isLegacyFormat, type LegacyFormat, type LegacyRecord } from "../legacy";
import { effectiveStatus } from "./licenses";

export interface ImportRow { ref: string; token: string; customer_name?: string; status?: "active" | "suspended" | "revoked"; notes?: string }
export interface ImportInput { product_id: string; format: string; source: string; backup_ref: string; source_sha256: string; dry_run?: boolean; rows: ImportRow[] }

const MAX_ROWS = 200;

async function publicKeys(env: Env, productId: string, format: string): Promise<string[]> {
  return (await all<{ public_key_spki_b64: string }>(env.DB, "SELECT public_key_spki_b64 FROM legacy_public_keys WHERE product_id = ? AND format = ?", productId, format)).map((r) => r.public_key_spki_b64);
}

/** Entitlement-preserving mapping: nothing is invented. first-use legacy licenses have no device limit (0), device/tenant-bound ones keep 1. */
function mapRecord(rec: LegacyRecord) {
  return {
    type: rec.kind === "lifetime" ? ("lifetime" as const) : ("term" as const),
    maxDevices: rec.binding.policy === "first-use" ? 0 : 1,
  };
}

export async function importLegacy(env: Env, actor: Actor, input: ImportInput) {
  if (!isLegacyFormat(input.format)) throw new HttpError(400, "invalid_request", "unknown legacy format");
  if (!Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > MAX_ROWS) throw new HttpError(400, "invalid_request", `rows must contain 1..${MAX_ROWS} entries`);
  if (!/^[a-f0-9]{64}$/i.test(input.source_sha256)) throw new HttpError(400, "invalid_request", "source_sha256 (checksum of the verified backup/export) is required");
  if (!input.backup_ref || input.backup_ref.length < 3) throw new HttpError(400, "backup_required", "backup_ref is required: a verified backup must exist before importing");
  const product = await one<any>(env.DB, "SELECT * FROM products WHERE id = ?", input.product_id);
  if (!product) throw new HttpError(404, "product_not_found");
  const adapter = ADAPTERS[input.format as LegacyFormat];
  const keys = await publicKeys(env, input.product_id, input.format);
  if (!keys.length) throw new HttpError(409, "no_legacy_public_key", "Register the product's legacy PUBLIC key(s) first; imports are verified against them");

  const batchId = newId(), started = nowIso(), dry = !!input.dry_run;
  await run(env.DB, "INSERT INTO migration_batches (id, source, format, product_id, source_sha256, backup_ref, dry_run, started_at, source_count, actor_id) VALUES (?,?,?,?,?,?,?,?,?,?)",
    batchId, input.source, input.format, input.product_id, input.source_sha256.toLowerCase(), input.backup_ref, dry ? 1 : 0, started, input.rows.length, actor.id);

  let imported = 0, skipped = 0, errors = 0;
  const results: { ref: string; status: string; error?: string; license_id?: string }[] = [];
  for (const row of input.rows) {
    const token = row.token.trim();
    const origHash = await sha256Hex(normalizeKey(token)); // same normalisation as storage (outer whitespace only), so reconciliation compares like with like
    const rec = async (status: string, error?: string, licenseId?: string) => {
      results.push({ ref: row.ref, status, error, license_id: licenseId });
      await run(env.DB, "INSERT INTO migration_records (id, batch_id, source_ref, original_sha256, license_id, status, error, created_at) VALUES (?,?,?,?,?,?,?,?)", newId(), batchId, row.ref, origHash, licenseId ?? null, status, error ?? null, nowIso());
    };
    try {
      const res = await adapter.verify(token, keys);
      if (!res.ok) { errors++; await rec("error", `${res.error}${res.detail ? ": " + res.detail : ""}`); continue; }
      const r = res.record;
      if (r.productInPayload && r.productId !== input.product_id) { errors++; await rec("error", `product mismatch: token is for ${r.productId}`); continue; }
      const nkey = normalizeKey(token);
      const hash = await keyLookupHash(env, nkey);
      if (await one(env.DB, "SELECT id FROM licenses WHERE key_hash = ?", hash)) { skipped++; await rec("skipped_duplicate"); continue; }
      let id = r.legacyId;
      if (await one(env.DB, "SELECT id FROM licenses WHERE id = ?", id)) id = `${r.legacyId}@r${r.revision}`; // another revision/replacement of the same legacy license id
      if (await one(env.DB, "SELECT id FROM licenses WHERE id = ?", id)) { errors++; await rec("error", "license id collision"); continue; }
      const m = mapRecord(r);
      if (!dry) {
        const ts = nowIso();
        let customerId: string | null = null;
        const cname = row.customer_name ?? r.customer;
        if (cname) {
          customerId = newId();
          await run(env.DB, "INSERT INTO customers (id, name, reference, source, created_at) VALUES (?,?,?,?,?)", customerId, cname, r.customerRef, `legacy:${batchId}`, ts);
        }
        await run(env.DB,
          `INSERT INTO licenses (id, key_hash, key_hint, key_enc, product_id, customer_id, license_type, status, max_devices, activation_count, offline_enabled, cloud_enabled,
             issued_at, starts_at, expires_at, revision, source, is_legacy, legacy_format, legacy_payload, migration_status, imported_at, notes, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,0,1,0,?,?,?,?,?,1,?,?,'imported',?,?,?,?)`,
          id, hash, nkey.slice(-4), await encryptSecret(env, nkey), input.product_id, customerId, m.type, row.status ?? "active", m.maxDevices,
          r.issuedAt, r.startsAt, r.expiresAt, r.revision || 1, `legacy:${input.format}:${batchId}`, input.format, JSON.stringify(r.raw), ts, row.notes ?? null, ts, ts);
      }
      imported++; await rec("imported", undefined, id);
    } catch (e: any) {
      errors++; await rec("error", `unexpected: ${e?.message ?? e}`);
    }
  }
  await run(env.DB, "UPDATE migration_batches SET finished_at = ?, imported_count = ?, skipped_count = ?, error_count = ?, status = 'completed' WHERE id = ?", nowIso(), imported, skipped, errors, batchId);
  await audit(env.DB, actor, dry ? "migration.dry_run" : "migration.import", "migration_batch", batchId, { product: input.product_id, format: input.format, source: input.source, imported, skipped, errors, source_sha256: input.source_sha256 });
  return { batch_id: batchId, dry_run: dry, source_count: input.rows.length, imported, skipped_duplicate: skipped, errors, results };
}

/** Reconciliation: counts must add up, and every imported license must still verify against the ORIGINAL public keys from its stored original token. */
export async function reconcile(env: Env, batchId: string) {
  const b = await one<any>(env.DB, "SELECT * FROM migration_batches WHERE id = ?", batchId);
  if (!b) throw new HttpError(404, "batch_not_found");
  const recs = await all<any>(env.DB, "SELECT * FROM migration_records WHERE batch_id = ?", batchId);
  const counts = { imported: 0, skipped_duplicate: 0, error: 0 } as Record<string, number>;
  for (const r of recs) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const keys = await publicKeys(env, b.product_id, b.format);
  const adapter = ADAPTERS[b.format as LegacyFormat];
  const problems: { license_id: string; problem: string }[] = [];
  let verified = 0;
  if (!b.dry_run) {
    for (const r of recs.filter((x) => x.status === "imported")) {
      const l = await one<any>(env.DB, "SELECT * FROM licenses WHERE id = ?", r.license_id);
      if (!l) { problems.push({ license_id: r.license_id, problem: "missing from Hub" }); continue; }
      const token = await decryptSecret(env, l.key_enc);
      if ((await sha256Hex(token)) !== r.original_sha256) { problems.push({ license_id: l.id, problem: "stored token differs from original" }); continue; }
      const res = await adapter.verify(token, keys);
      if (!res.ok) { problems.push({ license_id: l.id, problem: `no longer verifies: ${res.error}` }); continue; }
      if ((res.record.expiresAt ?? null) !== (l.expires_at ?? null) || (res.record.kind === "lifetime") !== (l.license_type === "lifetime")) { problems.push({ license_id: l.id, problem: "entitlement differs from original (expiry/type)" }); continue; }
      verified++;
      await run(env.DB, "UPDATE licenses SET migration_status = 'verified' WHERE id = ? AND migration_status = 'imported'", l.id);
    }
  }
  const accounted = counts.imported + counts.skipped_duplicate + counts.error;
  return {
    batch: { id: b.id, source: b.source, format: b.format, product_id: b.product_id, dry_run: !!b.dry_run, status: b.status, source_sha256: b.source_sha256, backup_ref: b.backup_ref },
    source_count: b.source_count, counts, accounted_for_all: accounted === b.source_count, verified, problems,
    ok: accounted === b.source_count && problems.length === 0 && counts.error === 0,
  };
}

export const listBatches = (env: Env) => all(env.DB, "SELECT * FROM migration_batches ORDER BY started_at DESC LIMIT 100");
export const batchRecords = (env: Env, id: string) => all(env.DB, "SELECT source_ref, original_sha256, license_id, status, error FROM migration_records WHERE batch_id = ? ORDER BY created_at", id);

export async function inventory(env: Env) {
  return all(env.DB, `SELECT l.product_id, l.legacy_format, l.migration_status, COUNT(*) AS n FROM licenses l WHERE l.is_legacy = 1 GROUP BY l.product_id, l.legacy_format, l.migration_status`);
}

/** Reversible: removes only licenses created by this batch that have no device activations. Original sources are never touched. */
export async function rollbackBatch(env: Env, actor: Actor, batchId: string) {
  const b = await one<any>(env.DB, "SELECT * FROM migration_batches WHERE id = ?", batchId);
  if (!b) throw new HttpError(404, "batch_not_found");
  if (b.status === "rolled_back") throw new HttpError(409, "invalid_state", "already rolled back");
  const used = await one<{ n: number }>(env.DB, `SELECT COUNT(*) n FROM devices d JOIN licenses l ON l.id = d.license_id WHERE l.source = ?`, `legacy:${b.format}:${batchId}`);
  if (used && used.n > 0) throw new HttpError(409, "has_activations", "Some imported licenses already have Hub device activations; roll back manually after review");
  const src = `legacy:${b.format}:${batchId}`;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM activation_events WHERE license_id IN (SELECT id FROM licenses WHERE source = ?)").bind(src),
    env.DB.prepare("DELETE FROM licenses WHERE source = ?").bind(src),
    env.DB.prepare("DELETE FROM customers WHERE source = ? AND id NOT IN (SELECT customer_id FROM licenses WHERE customer_id IS NOT NULL)").bind(`legacy:${batchId}`),
    env.DB.prepare("UPDATE migration_batches SET status = 'rolled_back' WHERE id = ?").bind(batchId),
  ]);
  await audit(env.DB, actor, "migration.rollback", "migration_batch", batchId);
  return { rolled_back: true };
}

/** POST /validate-legacy: verifies a legacy token against registered public keys. Read-only; never activates anything; no personal data returned. */
export async function validateLegacy(env: Env, token: string, productId: string, format?: string) {
  const product = await one<any>(env.DB, "SELECT id FROM products WHERE id = ?", productId);
  if (!product) return { valid: false, error: "unknown_product" };
  const candidates = (format ? [format] : Object.keys(ADAPTERS)).filter(isLegacyFormat);
  for (const f of candidates) {
    const adapter = ADAPTERS[f];
    if (!adapter.sniff(token)) continue;
    const keys = await publicKeys(env, productId, f);
    if (!keys.length) continue;
    const res = await adapter.verify(token, keys);
    if (!res.ok) { if (format) return { valid: false, format: f, error: res.error }; continue; }
    const r = res.record;
    if (r.productInPayload && r.productId !== productId) return { valid: false, format: f, error: "wrong_product" };
    const hub = await one<any>(env.DB, "SELECT * FROM licenses WHERE key_hash = ?", await keyLookupHash(env, normalizeKey(token)));
    const expired = r.expiresAt !== null && r.expiresAt < nowIso();
    return {
      valid: true, format: f, product_id: productId, kind: r.kind, issued_at: r.issuedAt, expires_at: r.expiresAt, expired,
      binding: r.binding.policy, imported: !!hub, hub_status: hub ? effectiveStatus(hub) : null,
    };
  }
  return { valid: false, error: "unrecognized_or_unverifiable" };
}
