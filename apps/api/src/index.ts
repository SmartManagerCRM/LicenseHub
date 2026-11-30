import type { Env } from "./env";
import { all, audit, ipHash, one, run, type Actor } from "./lib/db";
import { HttpError, json, oneOf, readJson, reqStr, str, int, newId, nowIso } from "./lib/util";
import { hit, prune } from "./lib/ratelimit";
import * as act from "./services/activation";
import * as lic from "./services/licenses";
import * as cat from "./services/catalog";
import * as mig from "./services/migration";
import * as auth from "./services/auth";
import { serveStatic } from "./static";
import { FILES } from "./dashboard-assets.generated";

type Ctx = { env: Env; req: Request; url: URL; ip: string; params: string[]; actor: Actor | null };
type Handler = (c: Ctx) => Promise<Response>;
const routes: { method: string; re: RegExp; h: Handler; public?: boolean }[] = [];
const add = (method: string, path: string, h: Handler, isPublic = false) =>
  routes.push({ method, re: new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "/?$"), h, public: isPublic });

const SESSION_COOKIE = "hub_session";
function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) { const [k, ...v] = part.trim().split("="); if (k === name) return v.join("="); }
  return null;
}
const need = (c: Ctx, perm: auth.Perm): Actor => {
  if (!c.actor) throw new HttpError(401, "unauthenticated");
  if (!auth.can(c.actor.role, perm)) throw new HttpError(403, "forbidden", "Your role does not allow this action");
  return c.actor;
};
const page = (u: URL) => ({ limit: Number(u.searchParams.get("limit") ?? 50), offset: Number(u.searchParams.get("offset") ?? 0) });

// ---------------------------------------------------------------- public client API (v1)
function clientReq(b: Record<string, unknown>): act.ClientRequest {
  return {
    key: reqStr(b, "license_key", { min: 8, max: 2048 }), product_id: reqStr(b, "product_id", { max: 100 }),
    device_public_key: reqStr(b, "device_public_key", { min: 80, max: 400 }), ts: int(b, "ts", { min: 1, max: 4_000_000_000 })!,
    signature: reqStr(b, "signature", { min: 64, max: 200 }), label: str(b, "device_label", { optional: true, max: 80 }),
    app_version: str(b, "app_version", { optional: true, max: 40 }), transfer_code: str(b, "transfer_code", { optional: true, max: 40 }),
  };
}
const clientOp = (fn: (e: Env, r: act.ClientRequest, ip: string) => Promise<unknown>): Handler => async (c) => json(await fn(c.env, clientReq(await readJson(c.req)), c.ip));
add("POST", "/api/v1/license/activate", clientOp(act.activate), true);
add("POST", "/api/v1/license/verify", clientOp(act.verify), true);
add("POST", "/api/v1/license/deactivate", clientOp(act.deactivate), true);
add("POST", "/api/v1/license/transfer", async (c) => {
  const b = await readJson(c.req);
  const step = oneOf(b, "step", ["request", "claim"] as const)!;
  return json(await (step === "request" ? act.transferRequest : act.transferClaim)(c.env, clientReq(b), c.ip));
}, true);
// Key travels in headers, never in the URL (URLs end up in logs).
add("GET", "/api/v1/license/status", async (c) => {
  const key = c.req.headers.get("x-license-key"), pid = c.req.headers.get("x-product-id");
  if (!key || !pid) throw new HttpError(400, "invalid_request", "X-License-Key and X-Product-Id headers are required");
  return json(await act.status(c.env, key, pid, c.ip));
}, true);
add("POST", "/api/v1/license/validate-legacy", async (c) => {
  await hit(c.env.DB, `ip:${c.ip}`, 60, 120);
  await hit(c.env.DB, `legacy:${c.ip}`, 900, 60);
  const b = await readJson(c.req, 16 * 1024);
  return json(await mig.validateLegacy(c.env, reqStr(b, "token", { max: 8192 }), reqStr(b, "product_id", { max: 100 }), str(b, "format", { optional: true, max: 20 })));
}, true);
add("GET", "/api/v1/.well-known/signing-keys", async (c) =>
  json({ keys: await all(c.env.DB, "SELECT kid, alg, public_key_spki_b64, status, created_at FROM signing_keys ORDER BY created_at") }), true);
add("GET", "/api/health", async () => json({ ok: true }), true);

// ---------------------------------------------------------------- admin API
add("POST", "/api/admin/bootstrap", async (c) => {
  await hit(c.env.DB, `boot:${c.ip}`, 3600, 5);
  const b = await readJson(c.req);
  return json(await auth.bootstrap(c.env, reqStr(b, "token"), reqStr(b, "email"), reqStr(b, "password", { min: 1, max: 200 })), 201);
}, true);
add("POST", "/api/admin/login", async (c) => {
  const b = await readJson(c.req);
  const r = await auth.login(c.env, reqStr(b, "email"), reqStr(b, "password", { min: 1, max: 200 }), c.ip);
  return json({ admin: r.admin }, 200, { "set-cookie": `${SESSION_COOKIE}=${r.token}; HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age=${r.maxAge}` });
}, true);
add("POST", "/api/admin/logout", async (c) => {
  const t = cookie(c.req, SESSION_COOKIE); if (t) await auth.logout(c.env, t);
  return json({ ok: true }, 200, { "set-cookie": `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age=0` });
}, true);
add("GET", "/api/admin/me", async (c) => { if (!c.actor) throw new HttpError(401, "unauthenticated"); return json({ id: c.actor.id, email: c.actor.email, role: c.actor.role }); }, true);

add("GET", "/api/admin/dashboard", async (c) => { need(c, "dashboard.read"); return json(await cat.dashboard(c.env)); });

// products
add("GET", "/api/admin/products", async (c) => { need(c, "product.read"); return json({ items: await cat.listProducts(c.env) }); });
add("POST", "/api/admin/products", async (c) => {
  const a = need(c, "product.create"), b = await readJson(c.req);
  return json(await cat.createProduct(c.env, a, {
    id: reqStr(b, "id", { max: 100 }), code: str(b, "code", { optional: true, max: 12 }) ?? null, name: reqStr(b, "name", { max: 120 }),
    android_package: str(b, "android_package", { optional: true, max: 150 }) ?? null, domain: str(b, "domain", { optional: true, max: 200 }) ?? null,
    app_type: oneOf(b, "app_type", ["android", "web", "desktop", "hybrid"] as const)!,
    license_policy: oneOf(b, "license_policy", ["device-bound", "first-use", "tenant-bound"] as const, true),
    default_license_type: oneOf(b, "default_license_type", ["lifetime", "monthly", "annual", "trial"] as const, true),
    max_devices: int(b, "max_devices", { min: 1, max: 1000, optional: true }), offline_support: b.offline_support === true,
    offline_grace_days: int(b, "offline_grace_days", { min: 1, max: 365, optional: true }),
    activation_requirements: (b.activation_requirements as Record<string, unknown>) ?? {}, legacy_formats: Array.isArray(b.legacy_formats) ? (b.legacy_formats as string[]) : [],
  }), 201);
});
add("PATCH", "/api/admin/products/:id", async (c) => {
  const a = need(c, "product.update"), b = await readJson(c.req);
  if ("id" in b) throw new HttpError(400, "invalid_request", "product id is immutable");
  return json(await cat.updateProduct(c.env, a, decodeURIComponent(c.params[0]), b));
});
add("GET", "/api/admin/products/:id/legacy-keys", async (c) => { need(c, "migration.read"); return json({ items: await cat.listLegacyKeys(c.env, decodeURIComponent(c.params[0])) }); });
add("POST", "/api/admin/products/:id/legacy-keys", async (c) => {
  const a = need(c, "keys.manage"), b = await readJson(c.req);
  return json(await cat.addLegacyKey(c.env, a, decodeURIComponent(c.params[0]), reqStr(b, "format", { max: 20 }), reqStr(b, "label", { max: 80 }), reqStr(b, "public_key", { min: 80, max: 2000 })), 201);
});

// customers
add("GET", "/api/admin/customers", async (c) => { need(c, "customer.read"); const p = page(c.url); return json({ items: await cat.listCustomers(c.env, c.url.searchParams.get("q") ?? undefined, p.limit, p.offset) }); });
add("POST", "/api/admin/customers", async (c) => {
  const a = need(c, "customer.write"), b = await readJson(c.req);
  return json(await cat.createCustomer(c.env, a, { name: reqStr(b, "name", { max: 200 }), email: str(b, "email", { optional: true, max: 200 }), phone: str(b, "phone", { optional: true, max: 50 }), reference: str(b, "reference", { optional: true, max: 100 }), notes: str(b, "notes", { optional: true, max: 2000 }) }), 201);
});
add("PATCH", "/api/admin/customers/:id", async (c) => { const a = need(c, "customer.write"); return json(await cat.updateCustomer(c.env, a, c.params[0], await readJson(c.req))); });
add("GET", "/api/admin/customers/:id", async (c) => { need(c, "customer.read"); return json(await cat.customerProfile(c.env, c.params[0])); });

// licenses
function filters(u: URL): lic.ListFilter {
  const s = u.searchParams, p = page(u);
  return { q: s.get("q") ?? undefined, product: s.get("product") ?? undefined, customer: s.get("customer") ?? undefined, status: s.get("status") ?? undefined, type: s.get("type") ?? undefined, legacy: s.has("legacy") ? s.get("legacy") === "1" : undefined, ...p };
}
function createInput(b: Record<string, unknown>): lic.CreateInput {
  return {
    productId: reqStr(b, "product_id", { max: 100 }), customerId: str(b, "customer_id", { optional: true, max: 100 }) ?? null,
    type: oneOf(b, "license_type", lic.CREATABLE_TYPES, true), maxDevices: int(b, "max_devices", { min: 1, max: 1000, optional: true }),
    expiresAt: str(b, "expires_at", { optional: true, max: 40 }) ?? null, offline: typeof b.offline_enabled === "boolean" ? b.offline_enabled : undefined,
    cloud: typeof b.cloud_enabled === "boolean" ? b.cloud_enabled : undefined, notes: str(b, "notes", { optional: true, max: 2000 }) ?? null,
    trialDays: int(b, "trial_days", { min: 1, max: 365, optional: true }),
  };
}
add("GET", "/api/admin/licenses", async (c) => { need(c, "license.read"); return json(await lic.listLicenses(c.env, filters(c.url))); });
add("GET", "/api/admin/licenses/export", async (c) => {
  const a = need(c, "license.export");
  return new Response(await lic.exportCsv(c.env, a, filters(c.url)), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="licenses.csv"', "cache-control": "no-store" } });
});
add("POST", "/api/admin/licenses", async (c) => { const a = need(c, "license.create"); return json(await lic.createLicense(c.env, a, createInput(await readJson(c.req))), 201); });
add("POST", "/api/admin/licenses/bulk", async (c) => {
  const a = need(c, "license.create"), b = await readJson(c.req);
  return json({ items: await lic.createBulk(c.env, a, createInput(b), int(b, "count", { min: 1, max: 100 })!) }, 201);
});
add("GET", "/api/admin/licenses/:id", async (c) => {
  need(c, "license.read");
  const l = await lic.getLicense(c.env, c.params[0]);
  return json({ license: lic.view(l), devices: await act.listDevices(c.env, l.id), events: await all(c.env.DB, "SELECT event, device_id, detail, created_at FROM activation_events WHERE license_id = ? ORDER BY created_at DESC LIMIT 50", l.id) });
});
add("POST", "/api/admin/licenses/:id/suspend", async (c) => { const a = need(c, "license.suspend"); return json(await lic.suspendLicense(c.env, a, c.params[0], str(await readJson(c.req), "reason", { optional: true, max: 500 }))); });
add("POST", "/api/admin/licenses/:id/reinstate", async (c) => { const a = need(c, "license.suspend"); return json(await lic.reinstateLicense(c.env, a, c.params[0], str(await readJson(c.req), "reason", { optional: true, max: 500 }))); });
add("POST", "/api/admin/licenses/:id/revoke", async (c) => { const a = need(c, "license.revoke"); return json(await lic.revokeLicense(c.env, a, c.params[0], str(await readJson(c.req), "reason", { optional: true, max: 500 }))); });
add("POST", "/api/admin/licenses/:id/renew", async (c) => {
  const a = need(c, "license.renew"), b = await readJson(c.req);
  return json(await lic.renewLicense(c.env, a, c.params[0], { expiresAt: str(b, "expires_at", { optional: true, max: 40 }), months: int(b, "months", { min: 1, max: 120, optional: true }) }));
});
add("POST", "/api/admin/licenses/:id/transfer", async (c) => {
  const a = need(c, "license.transfer"), b = await readJson(c.req);
  return json(await lic.transferLicense(c.env, a, c.params[0], reqStr(b, "to_customer_id", { max: 100 }), b.reset_devices === true));
});
add("PATCH", "/api/admin/licenses/:id", async (c) => {
  const a = need(c, "license.limits"), b = await readJson(c.req);
  return json(await lic.updateLicenseLimits(c.env, a, c.params[0], int(b, "max_devices", { min: 0, max: 1000 })!, str(b, "notes", { optional: true, max: 2000 })));
});
add("POST", "/api/admin/licenses/:id/reveal-key", async (c) => { const a = need(c, "license.reveal"); return json({ license_key: await lic.revealKey(c.env, a, c.params[0]) }); });

// assisted offline activation (apps with no internet permission)
add("POST", "/api/admin/licenses/:id/offline-certificate", async (c) => {
  const a = need(c, "license.offline_cert"), b = await readJson(c.req);
  if (b.identity_verified !== true) throw new HttpError(400, "invalid_request", "Confirm that you verified the customer (identity_verified: true)");
  return json(await act.issueOfflineCertificate(c.env, a, c.params[0], reqStr(b, "activation_request", { min: 20, max: 600 }), str(b, "reason", { optional: true, max: 500 })));
});

// devices
add("POST", "/api/admin/licenses/:id/devices/:did/deactivate", async (c) => {
  const a = need(c, "device.manage");
  await cat.adminDeactivateDevice(c.env, a, c.params[1], c.params[0], str(await readJson(c.req), "reason", { optional: true, max: 500 }));
  return json({ ok: true });
});

// audit, migration, admins, signing keys
add("GET", "/api/admin/audit", async (c) => { need(c, "audit.read"); return json({ items: await cat.listAudit(c.env, { kind: c.url.searchParams.get("kind") ?? undefined, ...page(c.url) }) }); });
add("GET", "/api/admin/migration/inventory", async (c) => { need(c, "migration.read"); return json({ items: await mig.inventory(c.env) }); });
add("GET", "/api/admin/migration/batches", async (c) => { need(c, "migration.read"); return json({ items: await mig.listBatches(c.env) }); });
add("GET", "/api/admin/migration/batches/:id", async (c) => { need(c, "migration.read"); return json({ records: await mig.batchRecords(c.env, c.params[0]), reconciliation: await mig.reconcile(c.env, c.params[0]) }); });
add("POST", "/api/admin/migration/import", async (c) => {
  const a = need(c, "migration.run"), b = await readJson(c.req, 2 * 1024 * 1024);
  const rows = Array.isArray(b.rows) ? (b.rows as any[]).map((r) => ({ ref: reqStr(r, "ref", { max: 200 }), token: reqStr(r, "token", { max: 8192 }), customer_name: str(r, "customer_name", { optional: true, max: 200 }), status: oneOf(r, "status", ["active", "suspended", "revoked"] as const, true), notes: str(r, "notes", { optional: true, max: 500 }) })) : [];
  return json(await mig.importLegacy(c.env, a, { product_id: reqStr(b, "product_id", { max: 100 }), format: reqStr(b, "format", { max: 20 }), source: reqStr(b, "source", { max: 200 }), backup_ref: reqStr(b, "backup_ref", { max: 300 }), source_sha256: reqStr(b, "source_sha256", { max: 64 }), dry_run: b.dry_run === true, rows }), 201);
});
add("POST", "/api/admin/migration/batches/:id/rollback", async (c) => { const a = need(c, "migration.run"); return json(await mig.rollbackBatch(c.env, a, c.params[0])); });
add("GET", "/api/admin/admins", async (c) => { need(c, "admin.manage"); return json({ items: await auth.listAdmins(c.env) }); });
add("POST", "/api/admin/admins", async (c) => { const a = need(c, "admin.manage"), b = await readJson(c.req); return json(await auth.addAdmin(c.env, a, reqStr(b, "email"), reqStr(b, "password", { min: 1, max: 200 }), oneOf(b, "role", ["super_admin", "admin", "support", "viewer"] as const)!), 201); });
add("PATCH", "/api/admin/admins/:id", async (c) => {
  const a = need(c, "admin.manage"), b = await readJson(c.req);
  await auth.setAdmin(c.env, a, c.params[0], { role: oneOf(b, "role", ["super_admin", "admin", "support", "viewer"] as const, true), status: oneOf(b, "status", ["active", "disabled"] as const, true) });
  return json({ ok: true });
});
add("POST", "/api/admin/signing-keys", async (c) => {
  const a = need(c, "keys.manage"), b = await readJson(c.req);
  const kid = reqStr(b, "kid", { max: 40 });
  await run(c.env.DB, "INSERT INTO signing_keys (kid, alg, public_key_spki_b64, status, created_at) VALUES (?,?,?,?,?)", kid, "ES256", reqStr(b, "public_key", { min: 80, max: 2000 }), "active", nowIso());
  await audit(c.env.DB, a, "signing_key.add", "signing_key", kid);
  return json({ ok: true }, 201);
});

// ---------------------------------------------------------------- dispatcher
export async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  try {
    if (!url.pathname.startsWith("/api/")) return serveStatic(FILES, req.method, url.pathname) ?? json({ error: "not_found" }, 404);
    const ip = await ipHash(env, req);
    const match = routes.map((r) => ({ r, m: r.method === req.method ? url.pathname.match(r.re) : null })).find((x) => x.m);
    if (!match) {
      if (routes.some((r) => url.pathname.match(r.re))) throw new HttpError(405, "method_not_allowed");
      throw new HttpError(404, "not_found");
    }
    const isAdmin = url.pathname.startsWith("/api/admin/");
    if (isAdmin && req.method !== "GET") {
      // CSRF defence in depth on top of SameSite=Strict: custom header + same-origin check.
      const origin = req.headers.get("origin");
      if (req.headers.get("x-hub-csrf") !== "1") throw new HttpError(403, "csrf", "Missing CSRF header");
      if (origin && env.ALLOWED_ORIGIN && origin !== env.ALLOWED_ORIGIN) throw new HttpError(403, "csrf", "Cross-origin request refused");
    }
    const actor = isAdmin ? await auth.sessionActor(env, cookie(req, SESSION_COOKIE), ip) : null;
    if (isAdmin && !match.r.public && !actor) throw new HttpError(401, "unauthenticated");
    if (isAdmin) await hit(env.DB, `admin:${ip}`, 60, 600);
    if (Math.random() < 0.01) await prune(env.DB);
    const res = await match.r.h({ env, req, url, ip, params: (match.m as RegExpMatchArray).slice(1), actor });
    return withSecurityHeaders(res);
  } catch (e) {
    if (e instanceof HttpError) return withSecurityHeaders(json({ error: e.code, message: e.message }, e.status));
    console.error("unhandled", e instanceof Error ? e.message : e); // never log request bodies or keys
    return withSecurityHeaders(json({ error: "internal_error" }, 500));
  }
}

function withSecurityHeaders(res: Response): Response {
  const h = new Headers(res.headers);
  h.set("x-content-type-options", "nosniff"); h.set("referrer-policy", "no-referrer"); h.set("x-frame-options", "DENY");
  return new Response(res.body, { status: res.status, headers: h });
}

export default { fetch: handle } satisfies ExportedHandler<Env>;
export { newId };
