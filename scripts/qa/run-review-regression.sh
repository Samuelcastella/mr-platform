#!/usr/bin/env bash
# MR demo only: no Railway credentials, no production DB, no external payments.
set -euo pipefail
if [[ "${ALLOW_DESTRUCTIVE_TEST_DB:-}" != true || "${PGHOST:-}" != 127.0.0.1 || "${PGPORT:-}" != 55678 || "${PGDATABASE:-}" != mr_retiro_demo || "${PGUSER:-}" != mr_demo || "${API_BASE_URL:-}" != http://127.0.0.1:37891 || "${PORT:-}" != 37891 || -z "${PGPASSWORD:-}" ]]; then
  echo 'Refused: expected isolated MR fixture database and local API.' >&2
  exit 1
fi
if [[ -n "${RAILWAY_ENVIRONMENT_ID:-}" || -n "${DATABASE_URL:-}" || -n "${FINANCING_DATABASE_URL:-}" || -n "${CATALOG_API_URL:-}" ]]; then
  echo 'Refused: no deployed environment or external DB/API URL in this suite.' >&2
  exit 1
fi
export SIMULATED_PAYMENT_WEBHOOK_SECRET
SIMULATED_PAYMENT_WEBHOOK_SECRET="$(openssl rand -hex 32)"
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then echo "::add-mask::$SIMULATED_PAYMENT_WEBHOOK_SECRET"; fi
bun --no-env-file test services/catalog-api/test/startup-readiness.test.ts
bun --no-env-file run scripts/qa/startup-readiness-local.ts
(cd web/storefront && npm test)
bun --no-env-file run services/catalog-api/index.ts >/tmp/mr-qa-review-api.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in {1..50}; do
  if curl -fsS "$API_BASE_URL/health" >/dev/null 2>&1; then break; fi
  sleep 0.25
done
curl -fsS "$API_BASE_URL/health" >/dev/null || { tail -30 /tmp/mr-qa-review-api.log; exit 1; }
for suite in orders checkout fulfillment returns; do
  bun --no-env-file run "services/catalog-api/test/$suite.integration.ts"
done
bun --no-env-file run services/control-center/test/integration.ts
bun --no-env-file run scripts/qa/phone-control-center-local.ts
bun --no-env-file run scripts/qa/return-cash-browser-local.ts
