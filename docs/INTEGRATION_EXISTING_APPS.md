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
