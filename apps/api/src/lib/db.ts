import type { Env } from "../env";
import { b64urlEncode, newId, nowIso, sha256 } from "./util";

export async function one<T = Record<string, any>>(db: D1Database, sql: string, ...args: unknown[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...args).first<T>()) ?? null;
}
export async function all<T = Record<string, any>>(db: D1Database, sql: string, ...args: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...args).all<T>()).results ?? [];
}
export async function run(db: D1Database, sql: string, ...args: unknown[]) {
  return db.prepare(sql).bind(...args).run();
}

/** Privacy-preserving IP identifier for rate limits and event logs (the raw IP is never stored). */
export async function ipHash(env: Env, req: Request): Promise<string> {
  const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  return b64urlEncode((await sha256(`${env.HUB_KEY_PEPPER ?? ""}|ip|${ip}`)).slice(0, 12));
}

export interface Actor { id: string | null; email: string; role: string; ipHash?: string }

export async function audit(db: D1Database, actor: Actor | null, action: string, entity: string, entityId: string | null, detail?: unknown) {
  await run(db, "INSERT INTO audit_log (id, actor_id, actor_email, action, entity, entity_id, detail, ip_hash, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    newId(), actor?.id ?? null, actor?.email ?? "system", action, entity, entityId, detail === undefined ? null : JSON.stringify(detail), actor?.ipHash ?? null, nowIso());
}

export async function logEvent(db: D1Database, e: { licenseId?: string | null; deviceId?: string | null; productId?: string | null; event: string; detail?: unknown; ipHash?: string }) {
  await run(db, "INSERT INTO activation_events (id, license_id, device_id, product_id, event, detail, ip_hash, created_at) VALUES (?,?,?,?,?,?,?,?)",
    newId(), e.licenseId ?? null, e.deviceId ?? null, e.productId ?? null, e.event, e.detail === undefined ? null : JSON.stringify(e.detail), e.ipHash ?? null, nowIso());
}
