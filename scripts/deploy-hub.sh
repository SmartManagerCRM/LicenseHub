#!/usr/bin/env bash
# Builds the dashboard, embeds it in the Worker, deploys, then restores the (empty) generated stub so no build output is committed.
# Needs CLOUDFLARE_API_TOKEN (+ CLOUDFLARE_ACCOUNT_ID) or a prior `wrangler login`.
set -euo pipefail
cd "$(dirname "$0")/.."
trap 'git checkout -- apps/api/src/dashboard-assets.generated.ts' EXIT
(cd apps/dashboard && NEXT_TELEMETRY_DISABLED=1 npx next build)
node scripts/embed-dashboard.mjs
(cd apps/api && npx wrangler deploy)
