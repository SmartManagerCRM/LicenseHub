import type { Env } from "../env";
import { audit, one, run, type Actor } from "../lib/db";
import { hashPassword } from "../lib/crypto";
import { b64urlEncode, HttpError, newId, nowIso, randomBytes, sha256Hex, timingSafeEqual, utf8 } from "../lib/util";
import { hit } from "../lib/ratelimit";

export type Role = "super_admin" | "admin" | "support" | "viewer";
const RANK: Record<Role, number> = { viewer: 1, support: 2, admin: 3, super_admin: 4 };

/** Minimum role per capability. Anything not listed is super_admin only. */
export const PERMS = {
  "dashboard.read": "viewer", "license.read": "viewer", "customer.read": "viewer", "product.read": "viewer", "device.read": "viewer",
  "license.suspend": "support", "device.manage": "support", "customer.write": "admin",
  "license.create": "admin", "license.offline_cert": "admin", "license.renew": "admin", "license.transfer": "admin", "license.export": "admin", "license.limits": "admin",
  "product.update": "admin", "migration.read": "admin", "audit.read": "admin",
  "license.revoke": "super_admin", "license.reveal": "super_admin", "product.create": "super_admin", "admin.manage": "super_admin",
  "migration.run": "super_admin", "keys.manage": "super_admin",
} as const satisfies Record<string, Role>;
export type Perm = keyof typeof PERMS;

export function can(role: string, perm: Perm): boolean { return (RANK[role as Role] ?? 0) >= RANK[PERMS[perm]]; }

const SESSION_HOURS = 8, MAX_FAILS = 5, LOCK_MIN = 15, MIN_PASSWORD = 12;

async function iterations(env: Env) { return Math.min(Number(env.PASSWORD_HASH_ITERATIONS) || 100000, 100000); } // Workers WebCrypto PBKDF2 cap

async function createAdmin(env: Env, email: string, password: string, role: Role): Promise<string> {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "invalid_request", "invalid email");
  if (password.length < MIN_PASSWORD) throw new HttpError(400, "weak_password", `password must be at least ${MIN_PASSWORD} characters`);
  const salt = b64urlEncode(randomBytes(16)), it = await iterations(env), id = newId();
  try {
    await run(env.DB, "INSERT INTO admins (id, email, password_hash, password_salt, password_iterations, role, created_at) VALUES (?,?,?,?,?,?,?)",
      id, email.toLowerCase(), await hashPassword(password, salt, it), salt, it, role, nowIso());
  } catch { throw new HttpError(409, "email_in_use"); }
  return id;
}

/** One-time creation of the first super admin, guarded by the BOOTSTRAP_TOKEN secret. Refuses once any admin exists. */
export async function bootstrap(env: Env, token: string, email: string, password: string) {
  if (!env.BOOTSTRAP_TOKEN || !timingSafeEqual(utf8(await sha256Hex(token)), utf8(await sha256Hex(env.BOOTSTRAP_TOKEN)))) throw new HttpError(403, "forbidden");
  const n = (await one<{ n: number }>(env.DB, "SELECT COUNT(*) n FROM admins"))?.n ?? 0;
  if (n > 0) throw new HttpError(409, "already_bootstrapped");
  const id = await createAdmin(env, email, password, "super_admin");
  await audit(env.DB, { id, email, role: "super_admin" }, "admin.bootstrap", "admin", id);
  return { id };
}

export async function addAdmin(env: Env, actor: Actor, email: string, password: string, role: Role) {
  if (!(role in RANK)) throw new HttpError(400, "invalid_request", "invalid role");
  const id = await createAdmin(env, email, password, role);
  await audit(env.DB, actor, "admin.create", "admin", id, { email, role });
  return { id };
}

export async function login(env: Env, email: string, password: string, ip: string) {
  await hit(env.DB, `login:${ip}`, 900, 20);
  const bad = new HttpError(401, "invalid_credentials", "Invalid email or password");
  const a = await one<any>(env.DB, "SELECT * FROM admins WHERE email = ?", email.toLowerCase());
  if (!a) { await hashPassword(password, b64urlEncode(randomBytes(16)), 100000); throw bad; } // equalize timing
  if (a.status !== "active") throw bad;
  if (a.locked_until && a.locked_until > nowIso()) throw new HttpError(423, "account_locked", "Too many failed logins. Try again later.");
  const ok = (await hashPassword(password, a.password_salt, a.password_iterations)) === a.password_hash;
  if (!ok) {
    const fails = a.failed_logins + 1;
    await run(env.DB, "UPDATE admins SET failed_logins = ?, locked_until = ? WHERE id = ?", fails >= MAX_FAILS ? 0 : fails, fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MIN * 60_000).toISOString() : null, a.id);
    await audit(env.DB, { id: a.id, email: a.email, role: a.role, ipHash: ip }, "admin.login_failed", "admin", a.id);
    throw bad;
  }
  const token = b64urlEncode(randomBytes(32));
  await run(env.DB, "UPDATE admins SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?", nowIso(), a.id);
  await run(env.DB, "INSERT INTO admin_sessions (token_hash, admin_id, created_at, expires_at, ip_hash) VALUES (?,?,?,?,?)",
    await sha256Hex(token), a.id, nowIso(), new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString(), ip);
  await run(env.DB, "DELETE FROM admin_sessions WHERE expires_at < ?", nowIso());
  await audit(env.DB, { id: a.id, email: a.email, role: a.role, ipHash: ip }, "admin.login", "admin", a.id);
  return { token, admin: { id: a.id, email: a.email, role: a.role }, maxAge: SESSION_HOURS * 3600 };
}

export async function logout(env: Env, token: string) { await run(env.DB, "DELETE FROM admin_sessions WHERE token_hash = ?", await sha256Hex(token)); }

export async function sessionActor(env: Env, token: string | null, ip: string): Promise<Actor | null> {
  if (!token) return null;
  const r = await one<any>(env.DB, `SELECT a.id, a.email, a.role, a.status FROM admin_sessions s JOIN admins a ON a.id = s.admin_id
    WHERE s.token_hash = ? AND s.expires_at > ?`, await sha256Hex(token), nowIso());
  if (!r || r.status !== "active") return null;
  return { id: r.id, email: r.email, role: r.role, ipHash: ip };
}

export async function listAdmins(env: Env) {
  const { all } = await import("../lib/db");
  return all(env.DB, "SELECT id, email, role, status, created_at, last_login_at FROM admins ORDER BY created_at");
}
export async function setAdmin(env: Env, actor: Actor, id: string, patch: { role?: Role; status?: "active" | "disabled" }) {
  const t = await one<any>(env.DB, "SELECT * FROM admins WHERE id = ?", id);
  if (!t) throw new HttpError(404, "not_found");
  if (id === actor.id) throw new HttpError(409, "invalid_state", "You cannot change your own role or status");
  if (patch.role && !(patch.role in RANK)) throw new HttpError(400, "invalid_request");
  await run(env.DB, "UPDATE admins SET role = COALESCE(?, role), status = COALESCE(?, status) WHERE id = ?", patch.role ?? null, patch.status ?? null, id);
  if (patch.status === "disabled") await run(env.DB, "DELETE FROM admin_sessions WHERE admin_id = ?", id);
  await audit(env.DB, actor, "admin.update", "admin", id, patch);
}
