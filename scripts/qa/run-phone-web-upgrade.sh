#!/usr/bin/env bash
# Strictly isolated local/CI PostgreSQL; creates a separate DB and never resets it.
set -euo pipefail
[[ "${PGHOST:-}" == 127.0.0.1 && "${PGPORT:-}" == 55678 && "${PGUSER:-}" == mr_demo &&
   "${PGDATABASE:-}" == mr_upgrade_demo && "${API_BASE_URL:-}" == http://127.0.0.1:37891 &&
   "${PORT:-}" == 37891 && "${ALLOW_DESTRUCTIVE_TEST_DB:-}" == true &&
   -n "${PGPASSWORD:-}" && -n "${INTERNAL_API_TOKEN:-}" &&
   -z "${DATABASE_URL:-}" && -z "${FINANCING_DATABASE_URL:-}" &&
   -z "${CATALOG_API_URL:-}" && -z "${RAILWAY_ENVIRONMENT_ID:-}" ]] ||
 { echo 'Refused: non-isolated DB/API' >&2; exit 1; }
root="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$root"
baseline=3651a13b6d790115701ad2b94dfe1310a5481a22
git cat-file -e "$baseline^{commit}" 2>/dev/null || git fetch --depth 1 origin "$baseline"
work="$(mktemp -d)"; pid=
cleanup(){
 if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
 git worktree remove "$work/old" 2>/dev/null || true
}
trap cleanup EXIT
git worktree add --detach "$work/old" "$baseline"
bun --no-env-file -e 'import {SQL} from "bun";const db=new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:Bun.env.PGPASSWORD,database:"postgres",tls:false}); try { const [r]=await db.unsafe("SELECT current_user AS u,current_database() AS d"); const [v]=await db.unsafe("SHOW server_version_num"); if(r.u!=="mr_demo"||r.d!=="postgres"||!String(v.server_version_num).startsWith("18"))throw Error("wrong database identity"); await db.unsafe("CREATE DATABASE mr_upgrade_demo"); } finally { await db.close(); }'
run_phase(){
 local phase="$1" source="$2"
 if curl -sS --max-time 1 "$API_BASE_URL/health" >/dev/null 2>&1; then echo "Refused: API port occupied" >&2; exit 1; fi
 (cd "$source"; exec bun --no-env-file run services/catalog-api/index.ts) >"$work/$phase.log" 2>&1 & pid=$!
 for i in {1..160}; do
  if curl -fsS "$API_BASE_URL/health" >/dev/null 2>&1; then break; fi
  kill -0 "$pid" 2>/dev/null || { tail -25 "$work/$phase.log"; exit 1; }
  sleep .25
 done
 curl -fsS "$API_BASE_URL/health" >/dev/null
 bun --no-env-file run scripts/qa/phone-web-upgrade-local.ts "$phase"
 kill "$pid"; wait "$pid" || true; pid=
}
run_phase seed "$work/old"
run_phase candidate "$root"
run_phase verify-old "$work/old"
echo "PHONE/WEB upgrade and old-version readback PASSED. Database retained for local evidence."
