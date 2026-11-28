import { createRequire } from "node:module";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
type DatabaseSync = InstanceType<typeof DatabaseSync>;
import { readFileSync } from "node:fs";
import { webcrypto, createSign, generateKeyPairSync, sign as nodeSign, type KeyObject } from "node:crypto";
import type { Env } from "../src/env";
import { handle } from "../src";
import { generateSigningKeyPair } from "../src/lib/crypto";
import { proofMessage, deviceIdOf, type Op } from "../src/services/activation";
import { b64urlEncode, utf8 } from "../src/lib/util";

// ---------- D1 shim over node:sqlite (same SQL dialect as D1) ----------
class Stmt {
  private args: unknown[] = [];
  constructor(private db: DatabaseSync, private sql: string) {}
  bind(...a: unknown[]) { this.args = a.map((x) => (x === undefined ? null : x)); return this; }
  async first<T>() { return (this.db.prepare(this.sql).get(...(this.args as any[])) as T) ?? null; }
  async all<T>() { return { results: this.db.prepare(this.sql).all(...(this.args as any[])) as T[] }; }
  async run() { const r = this.db.prepare(this.sql).run(...(this.args as any[])); return { meta: { changes: Number(r.changes) }, success: true }; }
  exec() { return this.db.prepare(this.sql).run(...(this.args as any[])); }
}
export class ShimDB {
  raw = new DatabaseSync(":memory:");
  constructor() { this.raw.exec("PRAGMA foreign_keys = ON"); }
  prepare(sql: string) { return new Stmt(this.raw, sql); }
  async batch(stmts: Stmt[]) {
    this.raw.exec("BEGIN");
    try { const out = []; for (const s of stmts) out.push({ meta: { changes: Number(s.exec().changes) } }); this.raw.exec("COMMIT"); return out; }
    catch (e) { this.raw.exec("ROLLBACK"); throw e; }
  }
}

export const MIGRATION_UP = readFileSync(new URL("../../../migrations/0001_init.sql", import.meta.url), "utf8");
export const MIGRATION_DOWN = readFileSync(new URL("../../../migrations/down/0001_init.down.sql", import.meta.url), "utf8");

export async function makeEnv(): Promise<Env & { _db: ShimDB; signingPublicSpki: string }> {
  const db = new ShimDB();
  db.raw.exec(MIGRATION_UP);
  const kp = await generateSigningKeyPair();
  const rnd = () => Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString("base64");
  const env = {
    DB: db as unknown as D1Database, _db: db, HUB_MASTER_KEY: rnd(), HUB_KEY_PEPPER: rnd(),
    HUB_SIGNING_PRIVATE_JWK: JSON.stringify(kp.privateJwk), HUB_SIGNING_KID: kp.kid, BOOTSTRAP_TOKEN: "boot-token-for-tests",
    ALLOWED_ORIGIN: "https://licenses.smartmanager.me", PASSWORD_HASH_ITERATIONS: "1000", signingPublicSpki: kp.publicSpkiB64,
  };
  return env as any;
}

// ---------- HTTP helper ----------
export class Client {
  cookie = "";
  constructor(public env: Env, public ip = "1.2.3.4") {}
  async call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { "cf-connecting-ip": this.ip, "content-type": "application/json", ...extra };
    if (method !== "GET") headers["x-hub-csrf"] = "1";
    if (this.cookie) headers.cookie = this.cookie;
    const res = await handle(new Request("https://licenses.smartmanager.me" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), this.env);
    const sc = res.headers.get("set-cookie");
    if (sc) this.cookie = sc.split(";")[0].endsWith("=") ? "" : sc.split(";")[0];
    const text = await res.text();
    let data: any = text; try { data = JSON.parse(text); } catch { /* csv etc */ }
    return { status: res.status, data, headers: res.headers };
  }
}

export async function loginAs(env: Env, role: "super_admin" | "admin" | "support" | "viewer", ip = "9.9.9.9"): Promise<Client> {
  const email = `${role}@test.example`;
  const c = new Client(env, ip);
  const boot = await c.call("POST", "/api/admin/bootstrap", { token: "boot-token-for-tests", email: "root@test.example", password: "correct horse battery" });
  if (boot.status === 201 || boot.status === 409) { /* ok */ }
  const root = new Client(env, ip);
  const l = await root.call("POST", "/api/admin/login", { email: "root@test.example", password: "correct horse battery" });
  if (l.status !== 200) throw new Error("root login failed " + JSON.stringify(l.data));
  if (role === "super_admin") return root;
  const mk = await root.call("POST", "/api/admin/admins", { email, password: "another long password", role });
  if (mk.status !== 201 && mk.status !== 409) throw new Error("admin create failed " + JSON.stringify(mk.data));
  const c2 = new Client(env, ip);
  const r = await c2.call("POST", "/api/admin/login", { email, password: "another long password" });
  if (r.status !== 200) throw new Error("login failed " + JSON.stringify(r.data));
  return c2;
}

// ---------- simulated Android device (Keystore EC P-256 key) ----------
export class Device {
  priv!: KeyObject; spki!: string; id!: string;
  static async create(): Promise<Device> {
    const d = new Device();
    const kp = generateKeyPairSync("ec", { namedCurve: "P-256" });
    d.priv = kp.privateKey; d.spki = (kp.publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
    d.id = await deviceIdOf(d.spki); return d;
  }
  async body(op: Op, key: string, productId: string, extra: Record<string, unknown> = {}, opts: { ts?: number; extraSigned?: string; der?: boolean } = {}) {
    const ts = opts.ts ?? Math.floor(Date.now() / 1000);
    const norm = key.replace(/\s+/g, "");
    const nk = /^SMH-/i.test(norm) ? norm.toUpperCase() : norm;
    const msg = await proofMessage(op, productId, ts, nk, opts.extraSigned ?? "");
    const sig = nodeSign("sha256", Buffer.from(msg), { key: this.priv, dsaEncoding: opts.der ? "der" : "ieee-p1363" });
    return { license_key: key, product_id: productId, device_public_key: this.spki, ts, signature: b64urlEncode(sig), app_version: "1.0.0", ...extra };
  }
}

// ---------- offline certificate verification as an app would do it (public key only) ----------
export async function verifyCertificate(token: string, spkiB64: string): Promise<Record<string, any> | null> {
  const [h, p, s] = token.split(".");
  const pub = await webcrypto.subtle.importKey("spki", Buffer.from(spkiB64, "base64"), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const sig = Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const ok = await webcrypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, sig, utf8(`${h}.${p}`));
  return ok ? JSON.parse(Buffer.from(p.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString()) : null;
}

export { createSign, generateKeyPairSync, nodeSign };
