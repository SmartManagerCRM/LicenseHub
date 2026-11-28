# Backup and rollback procedures

## Before ANY migration of existing licenses (mandatory, enforced by the API)
1. Export each source register **read-only** (Installments license manager "Download register backup" + `.smikey` key backup; WSS license-tool register; Video-Funnel generator register and D1 `licenses` / `license_events`).
2. Store at least two offline copies. Compute the SHA-256 of the export file.
3. Open the Migration page → **Dry run** first. It writes nothing and reports exactly what would be imported or rejected.
4. Real import requires `backup_ref` (where the verified backup lives) and `source_sha256` (checksum of that export). Both are stored with the batch.
5. Open **Reconcile** for the batch. It must show: *source rows = imported + duplicates + errors*, every imported license **re-verified from its stored original token against the original public key**, and identical expiry/type. Do not proceed to a pilot until it is clean.

## Rolling back an import
Dashboard → Migration → **Roll back** (super admin). It removes only the licenses created by that batch **if none has Hub device activations**; originals are never touched, so
re-importing is always possible. Refused (`has_activations`) once devices are attached: review manually.

## Backing up the Hub database
```bash
npx wrangler d1 export smartmanager-license-hub --remote --output backups/hub-$(date +%F).sql   # backups/ is gitignored
```
D1 Time Travel also allows point-in-time restore (retention depends on plan, 7 days Free / 30 days Paid at the time of writing; verify in current Cloudflare docs): `npx wrangler d1 time-travel info smartmanager-license-hub`, `... restore --timestamp=…`.
Take an export **before** every schema migration and before every large import. Store exports encrypted and off-Cloudflare (they contain encrypted license keys and customer names).

## Schema rollback
`migrations/down/0001_init.down.sql` drops everything the migration created. **Destructive**: export first.

## Secrets
* Losing `HUB_MASTER_KEY` = stored license keys become unrecoverable (customers' licenses still work, because lookup uses the pepper hash; only "reveal key" breaks).
* Losing `HUB_KEY_PEPPER` = every lookup hash is wrong, so **all** activations fail until it is restored. Keep two offline copies.
* Losing `HUB_SIGNING_PRIVATE_JWK` = new certificates cannot be issued; existing ones keep verifying until they lapse. Rotate: generate a new key, add its public key to `signing_keys`, ship apps that trust **both**, then switch `HUB_SIGNING_KID`/JWK.
* Never rotate the pepper or master key without a re-encryption/re-hash migration.
