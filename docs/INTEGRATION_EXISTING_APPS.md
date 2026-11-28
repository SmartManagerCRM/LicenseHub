# Integrating existing applications (gradual, behaviour-preserving)

Rule for every app: **current licenses keep working exactly as today**. The Hub imports and records them; the app changes only when you decide, one app at a time.
Classes: **A** direct API · **B** compatibility adapter · **C** keep existing mechanism for now.

| App | Today | Class now | Path |
|---|---|---|---|
| WhatsApp Video Funnel | RS256 token verified by its Worker, state in its own D1 (1 license) | **B → A** (pilot) | 1) Register its RSA public key (`LICENSE_PUBLIC_KEY`) as legacy key, format `SMLIC-RS256`. 2) Import its single license (dry run → import → reconcile). 3) Worker calls the Hub; falls back to its local verification if the Hub is unreachable, so behaviour never gets worse. 4) New customers get Hub keys. |
| Installments | offline `.smilic`, no INTERNET permission | **C** (→ **B**) | Register its **release** public key (`license_public_key.pem`; never the TEST key). Import the register. Keep generating licenses with the current tool until D7 (see DECISIONS.md). Future app update: add Hub public key + accept Hub certificates *alongside* `.smilic`, offline via assisted activation. |
| WhatsApp-shoot | offline `WSS1`, first-use/device-bound, stop codes | **C** (→ **B**) | Same as Installments. First-use licenses import with **no device limit** (unchanged behaviour). Stop codes remain valid in the app; the Hub additionally records status. |
| Personal-AI | `PAA-EC`, licensing **not enforced**, dev key committed | **A** | Not shipped: adopt the SDK directly; **rotate the dev key first** (public repo exposes its private half). Confirm D6 (product id). |
| Agri-Business, Loyalty, E-commerce, AI-Agent | tenant/plan/trial in their own DB | out of scope for v1 | Entitlement integration later (they have no license keys to migrate). |

## Steps for any legacy app
1. **Backup** its register/exports and key backup (BACKUP_ROLLBACK.md).
2. Create the product (use `scripts/seed-products.sql`; keeps the existing id).
3. Register its legacy **public** key(s) (dashboard API `POST /products/:id/legacy-keys`). **Never upload a private key.**
4. **Dry-run import**, then import, then **Reconcile** until clean. Compare totals with the source register by hand once.
5. Spot check with `POST /api/v1/license/validate-legacy` on a few real licenses of each type (lifetime, subscription, expired).
6. Pilot (Video Funnel) → test existing licenses, new licenses, offline use, device transfers and error cases → only then the next app.
7. Do not touch the app's own checks in the same release; add the Hub path additively.

## What the importer preserves (tested)
Original token stored verbatim (encrypted) · signature re-verified from the stored token · license id · lifetime stays lifetime (no expiry) · fixed-term keeps its exact end date and is **not**
extended/auto-renewed · expired stays expired · first-use → unlimited devices (0), device/tenant-bound → 1 · customer name/ref · product association · source batch & import date · audit entry.
What it can **not** know: device activations that happened offline on phones (never reported anywhere).

## Option A app updates (decided; NOT yet applied: needs your go-ahead per app)
Goal: after the update the app accepts **Hub certificates in addition to its legacy license**, and the Hub becomes its only issuer. Nothing is removed.

**Common to Installments and WhatsApp-shoot** (both are Kotlin; their license logic is already pure JVM, so `license-sdk-core` can be added as a dependency):
1. Embed the Hub **public** signing key(s) (`kid` → SPKI). No secret, no new permission. **INTERNET stays absent** (their privacy promise is preserved).
2. Show the SDK's `offlineActivationRequest()` code on the existing activation screen (next to today's request code) and add a field to paste a certificate → `importCertificate()`.
3. Effective state = **valid if EITHER the legacy license verifies (unchanged code path) OR a Hub certificate is Valid**. Legacy licenses therefore behave exactly as before; this is purely additive.
4. Keep `allowBackup=false`/Keystore binding as is; the Hub certificate is bound to the same installation key the app already creates.
5. Release checklist: legacy sample licenses still activate (existing tests), new Hub certificate activates, wrong-device/wrong-product/tampered certificates refused, lifetime never lapses, clock-rollback guard unchanged, upgrade over an installed legacy license keeps it.

**Installments:** Hub device id = sha256(public key)[0..32] of a Keystore key (the app today uses a Keystore-wrapped secret → `deviceId`); add a small Keystore EC key for the Hub request, or reuse WSS's approach. Hub product id `smartmanager-installments`.
**WhatsApp-shoot:** it already has a Keystore EC P-256 installation key and an activation request code (`WSR1`); reuse that key for `SMH-ACT1` so one installation key serves both. Product id `com.smartmanager.whatsappshoot.lifetime`. Stop codes (`WSC1`) keep working for legacy licenses; for Hub certificates revocation is "don't re-issue" (certificates for lifetime licenses cannot be revoked offline: the same limit as today, documented).
**Video Funnel:** already server-verified: Worker adds a Hub check with local fallback (see table above).
**Personal-AI:** adopt SDK directly (not shipped), rotate dev key first.

What the owner does day to day after the update: Hub dashboard → create license → customer sends request code → Licenses → Manage → *Offline activation* → send certificate.
