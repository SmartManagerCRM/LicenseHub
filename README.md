# SmartManager License Hub

Central, reusable licensing for every SmartManager application, built to **preserve existing customers and licenses**: legacy licenses are imported and verified, never regenerated, extended, shortened or invalidated.

| Path | What |
|---|---|
| `docs/audit/PHASE1_AUDIT_REPORT.md` | Audit of the existing licensing in all repositories |
| `docs/DECISIONS.md` | Owner decisions D1–D7 (all decided) |
| `apps/api` | Cloudflare Worker REST API (TypeScript) + 84 automated tests |
| `apps/dashboard` | Next.js Super Admin dashboard (static export for Cloudflare Pages) |
| `migrations/` | D1 schema + reversible down migration |
| `android/` | Kotlin SDK: `license-sdk-core` (JVM, tested) and `license-sdk-android` (not yet compiled) |
| `docs/` | API, deployment, backup/rollback, integration guides |
| `scripts/` | local secret generation, product seed SQL (reviewed, not auto-applied) |

```bash
npm install && npm test                                   # API: 84 tests
cd android && gradle :license-sdk-core:test               # SDK: 17 tests (needs network for Maven Central)
```
**Status:** Hub API, dashboard, SDK core, WSS integration and Video Funnel pilot are built and tested. The Hub's D1 database exists and is migrated and seeded; **the Hub is deployed** at https://smartmanager-license-hub-api.smartmanagers.workers.dev (first admin not created yet) and **no real license has been imported yet**. See `docs/PILOT_RUNBOOK.md`.
