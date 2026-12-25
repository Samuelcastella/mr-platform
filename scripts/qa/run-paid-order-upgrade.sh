#!/usr/bin/env bash
set -euo pipefail
[[ "${PGHOST:-}" == 127.0.0.1 && "${PGPORT:-}" == 55678 && "${PGUSER:-}" == mr_demo &&
   "${PGDATABASE:-}" == mr_paid_upgrade_demo && "${API_BASE_URL:-}" == http://127.0.0.1:37891 &&
   "${PORT:-}" == 37891 && "${ALLOW_DESTRUCTIVE_TEST_DB:-}" == true &&
   -n "${PGPASSWORD:-}" && -n "${INTERNAL_API_TOKEN:-}" &&
   -z "${DATABASE_URL:-}" && -z "${FINANCING_DATABASE_URL:-}" &&
   -z "${CATALOG_API_URL:-}" && -z "${RAILWAY_ENVIRONMENT_ID:-}" ]] ||
 { echo 'Refused: non-isolated DB/API' >&2; exit 1; }
root="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$root"
oldApi=3651a13b6d790115701ad2b94dfe1310a5481a22
oldPanel=7ad73d69b8ef69324e5def1e4922a05d7ba68075
oldStore=d0fe92c614b457a6968f83c0b9e177d44fb9ea67
for ref in "$oldApi" "$oldPanel" "$oldStore"; do git cat-file -e "$ref^{commit}" 2>/dev/null || git fetch --depth 1 origin "$ref"; done
work="$(mktemp -d)"; pid=; panelpid=; storepid=
cleanup(){
 for p in "$panelpid" "$storepid" "$pid"; do if [[ -n "$p" ]]; then kill "$p" 2>/dev/null || true; wait "$p" 2>/dev/null || true; fi; done
 for suffix in api panel store; do git worktree remove "$work/$suffix" 2>/dev/null || true; done
}
trap cleanup EXIT
git worktree add --detach "$work/api" "$oldApi"
git worktree add --detach "$work/panel" "$oldPanel"
git worktree add --detach "$work/store" "$oldStore"
bun --no-env-file -e 'import {SQL} from "bun";const db=new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:Bun.env.PGPASSWORD,database:"postgres",tls:false});try{const [r]=await db.unsafe("SELECT current_user AS u,current_database() AS d");const [v]=await db.unsafe("SHOW server_version_num");if(r.u!=="mr_demo"||r.d!=="postgres"||!String(v.server_version_num).startsWith("18"))throw Error("wrong database");await db.unsafe("CREATE DATABASE mr_paid_upgrade_demo")}finally{await db.close()}'
check_free(){ if curl -sS --max-time 1 "$1/health" >/dev/null 2>&1; then echo 'Refused: QA port occupied' >&2; exit 1; fi; }
ready(){
 local url="$1" process="$2" logfile="$3"
 for i in {1..160}; do
  if curl -fsS "$url" >/dev/null 2>&1; then return; fi
  kill -0 "$process" 2>/dev/null || { tail -20 "$logfile"; exit 1; }
  sleep .25
 done
 curl -fsS "$url" >/dev/null
}
run_phase(){
 local phase="$1" source="$2"
 check_free "$API_BASE_URL"
 (cd "$source";exec bun --no-env-file run services/catalog-api/index.ts) >"$work/$phase.log" 2>&1 & pid=$!
 ready "$API_BASE_URL/health" "$pid" "$work/$phase.log"
 if [[ "$phase" == candidate ]]; then
  check_free http://127.0.0.1:37892; check_free http://127.0.0.1:37893
  (cd "$work/panel";exec env -i PATH="$PATH" PORT=37893 CATALOG_API_URL="$API_BASE_URL" CONTROL_CENTER_PASSWORD= CONTROL_CENTER_SESSION_SECRET= bun --no-env-file run services/control-center/index.ts) >"$work/panel.log" 2>&1 & panelpid=$!
  (cd "$work/store";exec env -i PATH="$PATH" PORT=37892 CATALOG_API_URL="$API_BASE_URL" node web/storefront/server.js) >"$work/store.log" 2>&1 & storepid=$!
  ready http://127.0.0.1:37893/ready "$panelpid" "$work/panel.log"
  ready http://127.0.0.1:37892/ready "$storepid" "$work/store.log"
 fi
 bun --no-env-file run scripts/qa/paid-order-upgrade-local.ts "$phase"
 if [[ -n "$panelpid" ]]; then kill "$panelpid";wait "$panelpid" || true;panelpid=;fi
 if [[ -n "$storepid" ]]; then kill "$storepid";wait "$storepid" || true;storepid=;fi
 kill "$pid";wait "$pid" || true;pid=
}
run_phase seed "$work/api"
run_phase candidate "$root"
run_phase verify-old "$work/api"
run_phase verify-candidate "$root"
echo "Paid order and partial-return upgrade/readback/forward recovery PASSED."
