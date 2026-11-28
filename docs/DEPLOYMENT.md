# Deployment

## Current state (2026-11-28)
| Item | State |
|---|---|
| D1 `smartmanager-license-hub` (`9c4cbd6f-6784-474f-bcef-cae68068838f`) | **Created**, migration 0001 applied and recorded in `d1_migrations`, **4 products seeded**, 0 licenses, 0 admins |
| Hub API Worker | **Not deployed**: the build session has no Cloudflare login (wrangler not authenticated) |
| Secrets | **Not set** (must be generated and stored by you; step 1) |
| Dashboard (Pages) / domain `licenses.smartmanager.me` | **Not deployed** |

Steps 2 is therefore already done; do steps 1, 3 and 4 from a machine where `wrangler login` works (or with `CLOUDFLARE_API_TOKEN` set).

## 0. Prerequisites
Node 22+, `npm install` at the repo root, a Cloudflare account, and the domain `smartmanager.me` in it (for `licenses.smartmanager.me`).

## 1. Generate secrets locally (never in chat, never in Git)
```bash
node scripts/generate-hub-secrets.mjs
```
Prints the secrets once. Store each with `npx wrangler secret put NAME` from `apps/api`.
**Back up `HUB_MASTER_KEY` and `HUB_KEY_PEPPER` offline.** The master key decrypts stored license keys; the pepper is required for every key lookup.
`HUB_SIGNING_PRIVATE_JWK` is the Hub's signing key. Keep a sealed offline copy. The *public* half goes into every app (see INTEGRATION_*.md).

## 2. Database (ALREADY DONE for production; shown for other environments)
```bash
cd apps/api
npx wrangler d1 create smartmanager-license-hub        # copy the returned id into wrangler.jsonc
npx wrangler d1 migrations list smartmanager-license-hub --remote
npx wrangler d1 migrations apply smartmanager-license-hub --remote   # applies migrations/0001_init.sql
```
Migration effects: creates 14 empty tables and indexes. It reads and writes **no** existing data and touches no other database.
Reverse: `migrations/down/0001_init.down.sql` (see BACKUP_ROLLBACK.md).

## 3. Deploy the API and register the signing key
```bash
npx wrangler deploy
```
Route it on the same origin as the dashboard: Workers route `licenses.smartmanager.me/api/*` → `smartmanager-license-hub-api`.
Create the first super admin once, with `BOOTSTRAP_TOKEN`: `POST /api/admin/bootstrap {token,email,password}` (refuses once any admin exists).
Register the **public** signing key: dashboard → or `POST /api/admin/signing-keys {kid, public_key}` (values printed by step 1).
Create the four existing products with `scripts/seed-products.sql` (review first), or in the dashboard.

## 4. Deploy the dashboard (Cloudflare Pages)
```bash
cd apps/dashboard && npm run build         # static export to apps/dashboard/out
npx wrangler pages deploy out --project-name smartmanager-license-hub
```
Custom domain `licenses.smartmanager.me` → the Pages project; the `/api/*` Worker route takes precedence for API calls, so cookies stay same-origin.
Recommended extra layer: put the dashboard behind Cloudflare Access (SSO / one-time PIN) so the admin login is not publicly reachable.

## 5. Free tier
Workers (100k req/day), D1 (5M rows read/day, 100k rows written/day, 5 GB) and Pages should be sufficient for this workload (limits as understood at the time of writing; verify current figures). Security/data integrity is **not** traded for the free tier:
if limits are hit, upgrade rather than drop checks. PBKDF2 is capped at 100,000 iterations by Workers' WebCrypto; compensated by lockout, rate limiting and the recommendation to use Access.

## Local development
`cd apps/api && cp ../../.dev.vars.example .dev.vars` (fill with `generate-hub-secrets.mjs` output), `npx wrangler d1 migrations apply smartmanager-license-hub --local`,
`npx wrangler dev`, and `cd apps/dashboard && npm run dev` (proxies `/api` to `127.0.0.1:8787`).
