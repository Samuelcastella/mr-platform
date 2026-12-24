#!/usr/bin/env bash
# Only disposable local/CI MR PostgreSQL; never run on deployed databases.
set -euo pipefail
[[ ${PGHOST:-} == 127.0.0.1 && ${PGPORT:-} == 55678 && ${PGUSER:-} == mr_demo && ${PGDATABASE:-} == mr_retiro_demo && -n ${PGPASSWORD:-} && ${API_BASE_URL:-} == http://127.0.0.1:37891 && ${PORT:-} == 37891 && ${ALLOW_DESTRUCTIVE_TEST_DB:-} == true && -z ${DATABASE_URL:-} && -z ${FINANCING_DATABASE_URL:-} && -z ${CATALOG_API_URL:-} && -z ${RAILWAY_ENVIRONMENT_ID:-} ]] || { echo "Refusing non-demo settings" >&2; exit 1; }
if curl -fsS "$API_BASE_URL/health" >/dev/null 2>&1; then echo "Refusing occupied QA API port" >&2; exit 1; fi
pid=""
trap 'if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi' EXIT
echo "Bun $(bun --version)"
export SIMULATED_PAYMENT_WEBHOOK_SECRET="$(openssl rand -hex 32)"
for n in 1 2 3; do
  export PGDATABASE="mr_stress_demo_$n"
  bun --no-env-file -e 'import {SQL} from "bun";const db=new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:Bun.env.PGPASSWORD,database:"postgres",tls:false});const [identity]=await db`SELECT current_user AS actor,current_database() AS db`;if(identity.actor!=="mr_demo"||identity.db!=="postgres"||!/^mr_stress_demo_[123]$/.test(Bun.env.PGDATABASE))throw Error("DEMO only");await db.unsafe("CREATE DATABASE "+Bun.env.PGDATABASE);await db.close()'
  bun --no-env-file run services/catalog-api/index.ts >"/tmp/mr-stress-review-$n-api.log" 2>&1 & pid=$!
  for i in {1..100}; do if curl -fsS "$API_BASE_URL/ready" >/dev/null 2>&1; then break; fi; sleep .25; done
  curl -fsS "$API_BASE_URL/ready" >/dev/null
  timeout 60s bun --no-env-file run services/catalog-api/test/orders.integration.ts
  bun --no-env-file -e 'import {SQL} from "bun";const db=new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:Bun.env.PGPASSWORD,database:Bun.env.PGDATABASE,tls:false});const [r]=await db`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND state LIKE ${"idle in transaction%"}`;if(r.n!==0)throw Error("unclosed transaction");console.log("No idle transactions",r.n);await db.close()'
  kill "$pid"; wait "$pid" || true; pid=""
  echo "STRESS $n PASS"
done
