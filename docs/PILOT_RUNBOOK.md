# Rollout runbook: WhatsApp-shoot, then Video Funnel pilot

## What is ready
| Piece | Where | State |
|---|---|---|
| Hub API + dashboard | this repo, branch `claude/brave-cannon-5dednp` | built, 88 API tests |
| Hub database | Cloudflare D1 `smartmanager-license-hub` | created, migrated, 4 products seeded |
| WSS accepts Hub certificates | `SmartManagerCRM/WhatsApp-shoot` branch `claude/hub-certificate-acceptance` | 72 license-core tests pass (58 existing + 14 new); **app module not compiled here** |
| Funnel Hub check (off by default) | `SmartManagerCRM/whatsapp-video-funnel` branch `claude/hub-license-pilot` | 132 pass; 1 pre-existing unrelated failure (needs PWA build) |
| Import tool | `scripts/hub-import.mjs` | tested against the real handler |
No pull requests were opened and no default branch was changed.

## Order of work (each step is gated on the previous one)
1. **Deploy the Hub** (DEPLOYMENT.md steps 1, 3, 4). Create the first super admin, register the Hub **public** key (`POST /api/admin/signing-keys`).
2. **Funnel first** (server-side, one license, reversible by unsetting a variable):
   `export HUB_ADMIN_EMAIL=… HUB_ADMIN_PASSWORD=…` then
   `node scripts/hub-import.mjs --hub https://licenses.smartmanager.me --product smartmanager-whatsapp-video-funnel --format SMLIC-RS256 --tokens funnel-token.txt --source "Funnel D1 2026-11-28" --backup-ref "<where the verified backup is>" --register-public-key funnel-public.pem`
   (dry run first, add `--yes` to import). Needs: the Funnel's RSA **public** key (the value of its `LICENSE_PUBLIC_KEY` secret, also shown in the Windows generator) and the token (D1: `SELECT token FROM licenses WHERE id='lic_94850905eecc391f'`). Reconciliation must be CLEAN.
   Then merge the Funnel branch, deploy it, set `HUB_URL` + `HUB_MODE=observe`, and follow `docs/LICENSE_HUB_PILOT.md` in that repo.
3. **WSS**: put the Hub public key in `hub-public-keys.txt` (or `WSS_HUB_PUBLIC_KEYS`), build a **debug** APK in CI/Android Studio, test on a real phone: legacy WSS1 license still activates; request code (`WSR1…`) → Hub *Offline activation* → paste certificate → active; wrong phone refused. Only then a release build.
4. Import the WSS register (`--format WSS1`, needs its public key `license-public-key.txt` and the exported licenses) so Hub records existing customers.

## Things only you can provide
Cloudflare login for the deploy, the Funnel's RSA public key + token export, WSS register export, an Android build/test device.
