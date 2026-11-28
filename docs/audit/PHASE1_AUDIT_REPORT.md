# SmartManager License Hub — Phase 1 Audit Report

Date: 2026-11-28 · Status: **Audit only. No code written, nothing modified, nothing deployed.**
Method: read-only inspection of the 12 repositories in the `SmartManagerCRM` GitHub org (shallow clones, HEAD only) and read-only queries
against the connected Cloudflare account (list calls plus one `SELECT COUNT(*)` on the licenses tables). Every statement below is
traceable to a file or query result; anything I could not see is listed in section 9 and **not guessed**.

---

## 1. Application inventory

| # | Repo | App | Platform | Package / domain found | Licensing mechanism | Last commit |
|---|------|-----|----------|------------------------|---------------------|-------------|
| 1 | `Installments` | SmartManager Installments | Android (Kotlin) + Python/JS generators | `com.smartmanager.installments`; product id `smartmanager-installments` | **Offline signed license, device-bound (ECDSA P-256)** | 2026-10-28 |
| 2 | `WhatsApp-shoot` | WhatsApp Shoot (WSS) | Android (Kotlin) + Kotlin license-tool (jar) | `com.smartmanager.whatsappshoot`; product `com.smartmanager.whatsappshoot.lifetime` | **Offline signed license, first-use or device-bound (ECDSA P-256)**, optional term/revoke codes | 2026-11-17 |
| 3 | `whatsapp-video-funnel` | WhatsApp Video Funnel | Cloudflare Worker + D1 + R2 + PWA; .NET WPF generator | worker `smartmanager-video`; product `smartmanager-whatsapp-video-funnel` | **RS256 JWS tokens (`.smlic`), verified server-side, state in D1** | 2026-10-31 |
| 4 | `Personal-AI-Assistant-` | Personal AI Assistant | Android (Kotlin) + Kotlin CLI generator | `com.smartmanager.ai` | **Offline signed license, device-bound (ECDSA P-256), currently NOT enforced** | 2026-11-01 |
| 5 | `Agri-Business` | Agri-Business | Next.js + Postgres (Drizzle), Docker/Caddy | no license code; has company sign-up with free trial and a Super Admin | **SaaS tenant/trial model, no license keys** | 2026-11-24 |
| 6 | `Loyalty` | Loyalty | Vite/React + Supabase | no license keys; plan + 14-day trial, `subscriptions` ledger | **SaaS subscription model, no license keys** | 2026-10-29 |
| 7 | `E-commerce` | E-commerce (multi-tenant) | Next.js + Supabase | `tenant_management` migration, Starter/Professional plans | **SaaS tenant plans, no license keys** | 2026-09-27 |
| 8 | `AI-Agent` | AI Agent | Next.js + Supabase | `agent.smartmanager.me` referenced; subscriptions emails | **SaaS subscription, no license keys** (only "licence" hits are icon-library text) | 2026-10-12 |
| 9 | `Affiliate` | Affiliate | Next.js | none found | none | 2026-09-24 |
| 10 | `Projects` | Projects | Vite/React + Supabase | none found | none | 2026-09-14 |
| 11 | `Clinic-Sales` | Clinic Sales | Vite/React + Supabase | none found | none | 2026-09-13 |

Also seen, not an app: the `selected-items.smartmanager.me` domain (Next.js app, which repo it comes from is not confirmed), `support@smartmanager.me` as the common sender.

**The examples in the brief (SMI, SMA, SMW, SMR, SMC) are not codes found in the code.** The only product identifiers that actually exist are the four strings in the table above (all different styles: reverse-DNS, kebab-case, a `.lifetime` suffix). I did not invent codes; the Hub's short codes need your decision (Decision D1).

`whatsapp-video-funnel` is also the one backend that exists today: it owns a Worker, a D1 database and an R2 bucket, so "reuse existing infrastructure" has a concrete meaning (section 4).

## 2. Existing license architecture (per app)

### 2.1 Installments — `SMI-LIC` v1
- Generator signs with a private ECDSA P-256 key; app embeds public key(s) (`app/src/main/res/raw/license_public_key.pem`, a key ring keyed by `kid` so rotation is supported). The committed release public key is **not** the test key (good).
- Device binding: random 16-byte secret wrapped by Android Keystore; `deviceId = SHA-256("SMI-DEVICE-V1"||secret)` truncated to 80 bits, shown as `XXXX-XXXX-XXXX-XXXX-XXXX`. Activation request `SMI-ACT-1:<b64url json>.<checksum>`.
- Types: `lifetime`, `duration` (start + inclusive end day, with time zone). One device per license. Replacement = same `licenseId`, `revision + 1`, new device.
- Expiry behaviour: read-only mode, never deletes data. Clock rollback guard (24 h tolerance). **No `INTERNET` permission** by design.
- No server; "register/history" lives only in the owner's generator (Python `smilicgen` history, or the browser-based `license-manager/` page which stores key and register **in browser storage**).
- Tests: Kotlin `LicensingTests`, `PythonInteropTests` (Kotlin verifies licenses issued by Python and JS tools).

### 2.2 WhatsApp-shoot — `WSS1.` tokens
- ECDSA P-256 over `"WSS-LICENSE-v1\n"` + strict line-based payload (`v, product, id, policy, entitlement, issued, expires, rev, ref, bind`). Id = `WSS-` + 128 random bits.
- Policies: `first-use` (default; bound to the first installation that activates it, no request code) and `device-bound` (`bind` = hash of installation public key; request code `WSR1.…`).
- Entitlements: `lifetime`, `term` (since app 1.1.0). Revision counter `rev`. **Control codes `WSC1.…`** (signed "revoke up to rev N") that stop a license only once entered in the app.
- Activation record on phone signed by an Android Keystore key, proof-of-possession on every check, two redundant storage slots; since v1.2.2 a first-use license survives loss of the Keystore key.
- Offline-only, no phone-home by deliberate privacy promise. **A copied first-use code can be activated on several phones**; documented as a known limit.
- Public key is committed in `license-public-key.txt` (`WSS_LICENSE_PUBLIC_KEY` env override). Release build requires `signerSha256`.
- Tool: `license-tool` (Kotlin, GUI + CLI, committed `dist/license-tool.jar`).

### 2.3 whatsapp-video-funnel — RS256 JWS / `.smlic`
- Signed by a **separate Windows WPF generator** (RSA-3072, DPAPI-protected key, local issued-license register). Worker holds only `LICENSE_PUBLIC_KEY`.
- Claims: `lid, pid, client_name, tenant_id, tenant_slug, iat, type (LIFETIME|LIMITED), exp, features, max_numbers, renews, transfer_from`.
- **Server-side state in D1**: tables `licenses` and `license_events` (status `active|suspended|revoked|transferred`, `registered_phone`, `activated_at`, `last_verified_at`). Revocation/suspension, renew, transfer-with-owner-approval, one license per tenant, bound WhatsApp number.
- The stored token is re-verified on every check. 72 h last-known-good grace only for server key-config failures.
- This is the only app that already has a central server-side registry.

### 2.4 Personal-AI-Assistant — device-bound ECDSA, text payload
- Format: `base64url(canonical text payload).base64url(sig)`; payload `v=1,id,type(LIFETIME|TIMED),device,issued,expires,customer`; device code = hash of device identifiers. Clock-tamper guard.
- **Not enforced in the current build** (`-PenforceLicense=true` turns it on) per `docs/KNOWN_LIMITATIONS.md`, and **the embedded public key is the committed DEV key whose private half is in the repo** (`license-generator/dev-keys/DEV-ONLY-private.pk8.b64`). Anyone with repo access can forge licenses for any build that embeds it. The docs themselves say to rotate before distribution.
- Product id is not part of the payload at all, so a license cannot be tied to a product.

### 2.5 Agri-Business, Loyalty, E-commerce, AI-Agent
Multi-tenant web SaaS using plan/trial/subscription tables in their own Postgres/Supabase databases. No license keys, no activation. These are **entitlement systems, not license-key systems**; they are out of scope for key migration (see section 7).

### 2.6 Affiliate, Projects, Clinic-Sales
No licensing code found.

## 3. License formats — comparison

| App | Prefix / container | Algorithm | Product in payload | Device binding | Expiry types | Revocation | Server state |
|-----|-------------------|-----------|-------------------|----------------|--------------|------------|--------------|
| Installments | JSON `.smilic`, text `SMI-LIC-1.` | ES256 | yes (`product`) | yes, required | lifetime, duration | none (replacement only) | none |
| WhatsApp-shoot | `WSS1.` | ES256 | yes | first-use or device-bound | lifetime, term | offline control code `WSC1.` | none |
| Video-Funnel | JWS `.smlic` | RS256 | yes (`pid`) | tenant + WhatsApp number | LIFETIME, LIMITED | server-side | **D1** |
| Personal-AI | `<payload>.<sig>` | ES256 | **no** | yes | LIFETIME, TIMED | none | none |

Four formats, three signature layouts, two algorithms, four different key sets. There is no shared format to "standardize" onto without re-signing, and **re-signing is exactly what must not happen**.

## 4. Storage locations and existing infrastructure

| Item | Where it lives | Visible to me |
|------|----------------|---------------|
| Issued-license register for Installments | owner's PC (Python `history`) and/or **browser storage** of the License Manager page; private signing key `.smikey` backup | **No** |
| Issued-license register for WhatsApp-shoot | owner's license-tool data (local) | **No** |
| Issued-license register for Video-Funnel generator | owner's Windows PC (WPF local register); plus D1 `licenses` (activated ones only) | D1 yes, generator register no |
| Issued-license register for Personal-AI | none in repo | No |
| Private signing keys (production) | owner's machines/offline backups (by design not in Git) | **No, and should not be** |
| Cloudflare D1 | `smartmanager-video` (25 tables, 344 KB) | yes |
| Cloudflare R2 | `smartmanager-video-assets` | yes |
| Cloudflare KV | none | yes |
| Cloudflare Workers | `smartmanager-api` (modified 2026-11-24), `smartmanager-video`, plus 56 unrelated tenant-site workers (cafés/salons: `coffeebank`, `wesal`, …) | names only |

**Production D1 `smartmanager-video` (read-only `COUNT` queries):** `licenses` = 1 (1 active LIFETIME), `license_events` = 1, `tenants` = 1. That is the full server-side license inventory that exists today.

**Reuse decision:** there is no free-standing License Hub database. The existing D1 belongs to Video-Funnel and holds customer and WhatsApp credentials; putting the Hub in it would mix concerns and widen its blast radius. I recommend a **new, separate D1** (`smartmanager-license-hub`) and leaving `smartmanager-video` untouched. That is a deliberate exception to "reuse"; confirm in D3.
`smartmanager-api` Worker: I could list it but **could not read its code or bindings** through the connector (it returned only name/id). Which repo deploys it is unconfirmed. I did not assume it is license-related.

## 5. Customer, license and device records — what exists

- **Customers:** no customer table exists for the three offline apps. The only customer data is free text inside signed payloads (`customerName`, `customerRef`, `ref`, `customer`) and in the owner's local registers. Video-Funnel has `tenants` (1 row).
- **Licenses:** payloads inside every issued key (immutable, signed), plus owner registers (not accessible), plus D1 `licenses` (1 row).
- **Device activations:** offline apps have **no central activation records** at all; activations happen on the phone and are never reported. Only Video-Funnel records an activation (`activated_at`, `registered_phone`). So "existing device activations, where available" is: 0 centrally for Android apps, 1 for Video-Funnel.
- **Existing issued-license counts for Android apps are unknown to me.** I cannot say how many customers exist. That count lives in registers I cannot see.

## 6. Compatibility risks

1. **No server can ever "own" an offline license.** Installments, WhatsApp-shoot and Personal-AI have no INTERNET permission (the first two as an explicit privacy promise). Any design that requires them to call the Hub breaks that promise and requires a store-visible permission change and a new app release. They must stay valid with zero Hub involvement.
2. **Signatures are the license.** The existing keys only validate against the *original* signing keys. The Hub cannot mint, convert or "regenerate" those keys; any import must store the original token **byte-for-byte**, and any Hub-side verification must hold the existing *public* keys per product.
3. **Private signing keys are held by the owner, not by anything I can reach.** To keep issuing legacy-format licenses from the Hub, the Hub would need those private keys. Putting them in a Worker widens risk; recommended instead: keep issuing legacy formats with the existing tools in the interim, and have the Hub *register* them (import/ingest), while new licenses use a new Hub-signed format (D2).
4. **Registers are in unreachable places** (browser storage, local PCs). If those are lost before import, the inventory is incomplete. A verified backup of each is the first migration task.
5. **First-use WSS licenses are transferable by copying.** Importing them cannot create a device limit retroactively. The Hub may record "unlimited/unknown activations" for them; it must not impose a device limit that did not exist (would violate "never change an activation limit").
6. **Personal-AI is a forgery risk today**, independent of this project: dev private key committed and embedded. Whether that app has shipped to customers is unknown.
7. **Test/dev private keys are committed in several repos** (`TEST_ONLY_signing_key.pem` in Installments, test constants in the JS/Kotlin/TS tests, the Personal-AI dev key). Installments' release build is guarded against the placeholder and the test key; I did not verify the other guards work.
8. **Video-Funnel's token is bound to `tenant_id`/`slug`**; a Hub-issued replacement must preserve those claims or the Worker rejects it.
9. **Different expiry semantics:** Installments inclusive end day in a time zone; Video-Funnel end of UTC day; WSS epoch seconds with no tz. A Hub that normalizes to a single `expires_at` column must keep the original payload as the source of truth and show the normalized date as informational.
10. **Product-id mismatch:** Personal-AI payloads carry no product. Product association must be set by the owner at import (cannot be proven cryptographically).

## 7. Migration requirements (not yet started)

For each source: (a) verified backup, (b) read-only export, (c) import as **new rows, original token stored verbatim and verified against the original public key**, (d) `source`, `imported_at`, `legacy=true`, `migration_status`, (e) reconciliation count and checksum vs the export, (f) audit log entry, (g) down-migration that removes only imported rows.

Required inputs from you (I cannot obtain these): the registers/exports for Installments, WhatsApp-shoot, Video-Funnel generator and (if shipped) Personal-AI; the *public* key(s) actually embedded in each shipped build (to verify imports); and confirmation of which keys are production.

Web SaaS apps (Agri-Business, Loyalty, E-commerce, AI-Agent): not migrated in Phase 3. Recommendation: later optional **entitlement** integration (Hub issues/validates subscription state per tenant); their tenant data stays in their own DBs.

## 8. Recommended integration approach per application

| App | Class | Approach |
|-----|-------|----------|
| Installments | **C** now, **B** later | Keep existing offline mechanism untouched. Hub imports register and verifies against existing public keys (legacy adapter, `validate-legacy`). Optional later: SDK in *offline-verify-only* mode; no INTERNET permission added unless you decide. |
| WhatsApp-shoot | **C** now, **B** later | Same. Import register; legacy adapter understands `WSS1.`, control codes and `rev`. Hub becomes the system of record for issuing/renewing/stop codes, still signing with the existing key held by the owner. |
| whatsapp-video-funnel | **B**, best **pilot** | Already server-side. Hub adapter verifies RS256 `.smlic` with the existing public key; migrate its `licenses`/`license_events` rows (1 each) into the Hub; Worker later calls Hub API with fallback to local D1 so it **fails closed to current behaviour**. Smallest, lowest-risk population (1 license). |
| Personal-AI-Assistant | **A**, after fixing keys | Not enforcing yet, so no customer entitlements are at risk: ideal for adopting the new SDK/format from the start, *if* you confirm no shipped customer licenses exist (D4). Rotate the dev key first. |
| Agri-Business / Loyalty / E-commerce / AI-Agent | out of scope for v1 | Entitlement integration later (D5). |
| Affiliate / Projects / Clinic-Sales | n/a | Register as products when they need licensing. |

## 9. What I could not see (requests for access / information)

1. Owner registers and exports of issued licenses (Installments, WhatsApp-shoot, Video-Funnel generator, Personal-AI).
2. Which public keys are in shipped builds, and which Android apps are actually published/sold (Play Store, direct APK, count of customers).
3. The `smartmanager-api` Worker's code/bindings and the repo that deploys it. The Cloudflare connector returned only its name.
4. Other databases: Supabase projects (Loyalty, Projects, Clinic-Sales, E-commerce, AI-Agent) and Agri-Business's Postgres. Not inspected because they carry no license keys; say so if you want them reviewed.
5. Cloudflare Pages projects: not listable with my connector; the `licenses.smartmanager.me` DNS/zone status unknown.
6. Git history depth: clones were shallow (HEAD only). Past versions of formats were not examined.
7. `selected-items.smartmanager.me`: owning repo not identified.

## 10. Safety notes from the audit

- I made **no writes** anywhere: GitHub repos cloned read-only; Cloudflare calls were list/get plus one read-only `SELECT`. No tokens, keys or license strings were read out or recorded in this report.
- Do not reuse the dev keys: `Personal-AI-Assistant-` dev private key is public in a **public** GitHub repo.
- Several repos are **public** on GitHub. `WhatsApp-shoot/dist/license-tool.jar` is committed in a public repo; confirm it contains no production key material (I did not open it).
