# Decisions and open items

| # | Decision | Status |
|---|----------|--------|
| D1 | Keep the **existing product identifiers** as canonical IDs; short codes (SMI, WSS, …) are optional aliases | **Decided** (owner). Seed file: `scripts/seed-products.sql` |
| D2 | Hub **signs only new licenses** (Hub format `SMH-…` + ES256 certificates). Legacy private keys are not held by the Hub | **Decided** (owner) |
| D3 | New, separate D1 database `smartmanager-license-hub`; `smartmanager-video` is untouched | **Decided** (owner). **Not created yet**, see DEPLOYMENT.md |
| D4 | Personal-AI has no shipped customer licenses yet | **Decided** (owner): "Not yet". It can adopt the SDK from day one |
| D5 | The Hub is the **only issuing tool for all apps, from now on** | **Decided** (owner). Implementation consequences below |
| D6 | Personal-AI payloads carry no product id; the Android package `com.smartmanager.ai` is used as its canonical id | **Decided** (owner confirmed) |
| D7 | How should **already-shipped offline apps** receive licenses from the Hub? | **Decided: Option A** (owner). Hub side built; per-app updates pending approval, see below |

## D5 vs D2: the tension, stated plainly
Apps already in customers' hands (Installments, WhatsApp-shoot) only accept their **own** formats, verified against **their** embedded public keys.
A Hub-format key or certificate means nothing to those builds until they are updated. Combined with D2 (the Hub never holds the legacy private keys),
the Hub **cannot** issue licenses those shipped builds will accept. Two ways to make D5 true, and they can be combined:

* **A. Update the apps (recommended, no legacy private key leaves your control).** Ship an app update that embeds the Hub's *public* key and
  accepts Hub certificates **in addition to** the legacy format (legacy licenses keep working unchanged). For apps that must stay offline
  (no INTERNET permission, a stated privacy promise) the Hub adds *assisted offline activation*: the customer sends the device's activation request
  (as today), the owner issues the certificate **in the Hub dashboard** for that device key, and the customer imports it. Same workflow, but issued and
  recorded centrally. **Not built yet.** It is the natural next step after your go-ahead.
* **B. Legacy signer adapters in the Hub.** The Hub signs `SMI-LIC` / `WSS1` licenses with the existing private keys, stored as Worker secrets.
  Works with shipped apps immediately, but contradicts D2, puts keys that sign irrevocable lifetime licenses on an internet-facing service,
  and if the Worker is ever compromised every customer's license model is compromised. I do **not** recommend it, and have not built it.

Until D7 is decided, existing apps continue to be issued with their current tools; the Hub imports and records those licenses (Phase 3) and is the sole
issuer for every **new** app and for the Video Funnel (already server-verified) and Personal-AI (not shipped).
**I did not silently reinterpret D5 to mean "use legacy private keys".**

## D7 = Option A: status
**Built (Hub + SDK):** assisted offline activation. App shows a request code `SMH-ACT1.<public key>.<checksum>` → owner verifies the customer and issues a device-bound certificate in the dashboard
(Licenses → Manage → *Offline activation*; API `POST /api/admin/licenses/:id/offline-certificate`) → customer pastes it in the app → verified offline with the embedded Hub public key.
Counts against the device limit; re-issuing for the same device (renewals) is free; lifetime certificates have no end; subscription certificates run to the license end (there is no phone-home, so there is no
grace to extend), and a renewal is simply a newly issued certificate. Every issue needs an explicit "customer verified" confirmation, admin role, and is audited. 17 SDK tests + 8 Hub tests cover it.

**Not done, deliberately:** changes to the shipped apps. See INTEGRATION_EXISTING_APPS.md → "Option A app updates". Each needs your go-ahead per app, because those repos are customer-facing.
After an app is updated, the Hub is its only issuer. Until then, that app's existing licenses keep working and its legacy tool remains the only way to mint *new* keys for the old build.
That is the one remaining gap against "Hub is the only issuing tool", and it closes app by app.
