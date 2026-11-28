# License Hub API (v1)

Base: `https://licenses.smartmanager.me`. JSON in/out. Errors: `{"error":"<code>","message":"…"}`. All responses are `no-store`.

## Client protocol (apps)
No shared secret is embedded in any app. Authentication is **proof of possession of the installation's own EC P-256 key** (Android Keystore) plus knowledge of the license key.

**Request body (all POST operations)**
| field | meaning |
|---|---|
| `license_key` | Hub key (`SMH-XXXXX-XXXXX-XXXXX-XXXXX`, case/space tolerant) or an imported legacy token |
| `product_id` | the app's registered product id: always required, a key for another product is refused |
| `device_public_key` | X.509 SPKI of the installation key, base64 |
| `ts` | epoch seconds (±10 min) |
| `signature` | base64url ECDSA-SHA256 (DER or raw r‖s) over the **proof message** below |
| `device_label`, `app_version` | optional |

**Proof message** (UTF-8): `"HUB-v1\n" + op + "\n" + product_id + "\n" + ts + "\n" + hex(sha256(normalized_key)) + "\n" + extra`
`op` ∈ `activate | verify | deactivate | transfer-request | transfer-claim`; `extra` is empty except `transfer-claim` (= the transfer code, upper-case, no spaces).
A proof for one operation cannot be replayed as another, for another product, or for another key. `device_id = hex(sha256(spki))[0..32]`.

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/license/activate` | Bind this device (checks product, status, expiry, device limit atomically). Returns `certificate` |
| `POST /api/v1/license/verify` | Periodic online check; returns a fresh certificate. Failure codes tell the app to stop |
| `POST /api/v1/license/deactivate` | Device releases its own slot |
| `POST /api/v1/license/transfer` | `step:"request"` (old device → one-time code, 24 h) / `step:"claim"` + `transfer_code` (new device). Net device count unchanged |
| `GET /api/v1/license/status` | Non-sensitive status. Key in header `X-License-Key`, product in `X-Product-Id` (never in the URL) |
| `POST /api/v1/license/validate-legacy` | `{token, product_id, format?}` → verifies a legacy license against the registered legacy **public** keys. Read-only; returns no customer data |
| `GET /api/v1/.well-known/signing-keys` | Hub public signing keys (for apps/ops) |

Error codes: `invalid_license` (unknown key **or** wrong product, deliberately indistinguishable), `invalid_signature`, `stale_request`, `license_expired`, `license_suspended`, `license_revoked`,
`device_limit_reached`, `device_not_activated`, `invalid_transfer_code`, `product_inactive`, `rate_limited` (429).

**Brute force:** per-IP 120 req/min; 10 failed key attempts per 15 min per IP → 429 for that IP, including for correct keys. IPs are stored only as salted hashes.

## Certificate (offline license)
Compact token `base64url(header).base64url(payload).base64url(sig)`, header `{"alg":"ES256","typ":"SMH-CERT","kid":…}`, signature raw r‖s over `header.payload`.
Payload: `lid, pid, did, type, iat, rev, offline, devices` and, **for non-lifetime only**, `exp` (license end), `valid_until` (= min(exp, iat + grace)), `refresh_after`.
* **Lifetime certificates have no end**: a long internet outage can never invalidate them.
* Subscriptions get `offline_grace_days` (per product, default 14; 3 days when the product has no offline support), never beyond the license end.
* Apps must check: signature (embedded public key), `pid` = own product, `did` = own device id, then time rules (SDK does this).

## Admin API (`/api/admin/*`, cookie session)
Login: `POST /login {email,password}` → HttpOnly, Secure, SameSite=Strict cookie (8 h). Every non-GET needs header `X-Hub-CSRF: 1` and a same-origin `Origin`.
Roles: `viewer < support < admin < super_admin`.

| Area | Endpoints | Min role |
|---|---|---|
| Overview | `GET /dashboard` | viewer |
| Products | `GET /products`; `POST /products`; `PATCH /products/:id` | viewer / super_admin / admin |
| Legacy public keys | `GET|POST /products/:id/legacy-keys` | admin(read) / super_admin |
| Customers | `GET /customers[?q]`; `GET /customers/:id` (profile); `POST`; `PATCH /customers/:id` | viewer / admin |
| Licenses | `GET /licenses?q&product&customer&status&type&legacy&limit&offset`; `GET /licenses/:id`; `GET /licenses/export` (CSV) | viewer / admin(export) |
| Generate | `POST /licenses`; `POST /licenses/bulk {count≤100}` | admin |
| Lifecycle | `POST /licenses/:id/suspend` `reinstate` (support); `renew` `transfer` (admin); `revoke` (super_admin, **final**); `PATCH /licenses/:id` max devices (admin) | see left |
| Keys | `POST /licenses/:id/reveal-key` (audited) | super_admin |
| Devices | `POST /licenses/:id/devices/:deviceId/deactivate` | support |
| Offline activation | `POST /licenses/:id/offline-certificate {activation_request, identity_verified:true, reason?}` → `{device_id, certificate}` | admin |
| Audit | `GET /audit?kind=license\|activations\|migration` | admin |
| Migration | `GET /migration/inventory\|batches\|batches/:id` (admin); `POST /migration/import`; `POST /migration/batches/:id/rollback` | super_admin |
| Admins | `GET|POST /admins`; `PATCH /admins/:id` | super_admin |
| Signing keys | `POST /signing-keys` (public key only) | super_admin |

License keys are never returned by list/detail/export endpoints (masked `••••ABCD`). They are stored AES-256-GCM encrypted (retrievable by a super admin, audited) and looked up by HMAC-SHA256 with a server pepper.

## Assisted offline activation (apps without internet permission)
Request code shown by the app: `SMH-ACT1.<base64url SPKI>.<first 6 chars of base64url(sha256(SPKI))>` (public key only; checksum catches typos/truncation, whitespace is ignored).
The certificate is the same format as above plus `offline_assisted:true`. For subscriptions `valid_until == exp` and there is no `refresh_after`: the owner re-issues the certificate after a renewal.
Errors: `license_suspended|revoked|expired`, `device_limit_reached` (release the customer's old device first), `invalid_request` (bad code), `403` below admin.
