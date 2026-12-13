#!/usr/bin/env bash
# Smoke test of the Ratel platform (web/, OSS edition) from end to end:
#   1. a throwaway Postgres in Docker on a free port
#   2. the migrations
#   3. the Site Copilot seed (OTLP spans through the real traces route) and its drain ticks
#   4. a project API key for MCP
#   5. `next dev` on a free port
#   6. two MCP tools over HTTP: get_cost_by_day and run_rql
#   7. the first-run login (the /setup page, as a new install's admin), then screenshots of the
#      Agent health page and of one trace page
# Ends with PASS or FAIL and stops what it started. Never runs a test suite.
#
#   .claude/skills/verify/verify.sh [--keep] [--turns N]
#
#   --keep       leave the app and the database up at the end (prints how to stop them)
#   --turns N    turns to seed (default 200: enough for a 30-day health reading)
#   VERIFY_OUT   where the proof goes (default: $TMPDIR/ratel-verify/<time>)
#   VERIFY_RQL   the RQL text to run (default: traces by has_error)
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
SKILL_DIR="$REPO/.claude/skills/verify"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="${VERIFY_OUT:-${TMPDIR:-/tmp}/ratel-verify/$STAMP}"
TURNS=200
KEEP=0
RQL="${VERIFY_RQL:-select has_error, count(*) as traces from traces group by has_error}"
SLUG="site-copilot"
DB_CONTAINER="ratel-verify-$STAMP-$$"
BROWSER_SESSION="ratel-verify-$$"
DEV_PID=""
STARTED_AT=$(date +%s)
RESULT="FAIL"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --keep) KEEP=1; shift ;;
    --turns) TURNS="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)" # absolute: the steps run in web/

# ---- output helpers ---------------------------------------------------------------------------

step() { printf '\n\033[1;36m[%s] %s\033[0m\n' "$1" "$2"; }
ok() { printf '  \033[32mok\033[0m %s\n' "$*"; }
fail() {
  printf '  \033[31mFAIL\033[0m %s\n' "$*"
  exit 1
}
elapsed() { echo "$(($(date +%s) - STARTED_AT))s"; }

free_port() { python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])'; }

# Waits until "$@" succeeds, up to $1 seconds. A condition, never a fixed sleep.
wait_until() {
  local limit="$1"
  shift
  local start
  start=$(date +%s)
  until "$@" >/dev/null 2>&1; do
    (($(date +%s) - start > limit)) && return 1
    sleep 0.5
  done
}

kill_tree() {
  local pid="$1" child
  for child in $(pgrep -P "$pid" 2>/dev/null); do kill_tree "$child"; done
  kill "$pid" 2>/dev/null || true
}

cleanup() {
  local code=$?
  if [[ $KEEP == 1 && $RESULT == PASS ]]; then
    echo
    echo "kept: app http://localhost:${WEB_PORT:-?}  database $DB_CONTAINER"
    echo "stop: kill $DEV_PID; docker rm -f $DB_CONTAINER; agent-browser --session $BROWSER_SESSION close"
  else
    agent-browser --session "$BROWSER_SESSION" close >/dev/null 2>&1 || true
    [[ -n $DEV_PID ]] && kill_tree "$DEV_PID"
    docker rm -f "$DB_CONTAINER" >/dev/null 2>&1 || true
  fi
  echo
  if [[ $RESULT == PASS && $code == 0 ]]; then
    printf '\033[1;32mPASS\033[0m in %s  proof: %s\n' "$(elapsed)" "$OUT"
  else
    printf '\033[1;31mFAIL\033[0m in %s  logs and proof: %s\n' "$(elapsed)" "$OUT"
  fi
}
trap cleanup EXIT

# One JSON-RPC tools/call to /api/mcp. Prints the structuredContent; fails unless ok is true.
mcp_call() {
  local name="$1" args="$2" file="$OUT/mcp-$1.json"
  curl -sf -X POST "http://127.0.0.1:$WEB_PORT/api/mcp" \
    -H "authorization: Bearer $MCP_KEY" \
    -H 'content-type: application/json' \
    -H 'accept: application/json, text/event-stream' \
    -d "$(jq -nc --arg name "$name" --argjson args "$args" \
      '{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:$name,arguments:$args}}')" \
    | jq '.result.structuredContent' >"$file" || fail "$name: no answer from /api/mcp"
  [[ $(jq -r '.ok' "$file") == true ]] || {
    jq . "$file"
    fail "$name answered ok=false"
  }
}

ab() { agent-browser --session "$BROWSER_SESSION" "$@"; }

# ---- 1. database ------------------------------------------------------------------------------

step 1/7 "Postgres in Docker"
for tool in docker pnpm jq curl agent-browser python3; do
  command -v "$tool" >/dev/null || fail "$tool is not installed"
done
DB_PORT=$(free_port)
docker run -d --rm --name "$DB_CONTAINER" \
  -e POSTGRES_USER=ratel -e POSTGRES_PASSWORD=ratel -e POSTGRES_DB=ratel \
  -p "127.0.0.1:$DB_PORT:5432" --tmpfs /var/lib/postgresql/data \
  postgres:16-alpine >/dev/null || fail "docker run postgres"
wait_until 60 docker exec "$DB_CONTAINER" pg_isready -U ratel -d ratel -h 127.0.0.1 ||
  fail "Postgres not ready in 60s"
ok "$DB_CONTAINER on 127.0.0.1:$DB_PORT ($(elapsed))"

export DATABASE_URL="postgres://ratel:ratel@127.0.0.1:$DB_PORT/ratel"
export DATABASE_SSL=disable
# The OSS edition: its local organization is what the seed and the key use.
unset RATEL_COMPOSITION

# ---- 2. migrations ----------------------------------------------------------------------------

step 2/7 "Migrations"
(cd "$REPO/web" && pnpm -s migrate) >"$OUT/migrate.log" 2>&1 || fail "migrate (see $OUT/migrate.log)"
ok "schema up to date ($(elapsed))"

# ---- 3. seed ----------------------------------------------------------------------------------

step 3/7 "Seed Site Copilot: $TURNS turns over 30 days, 4 drain ticks"
# The idle close of 1 s lets the last tick close the open turns, so health has a full reading.
(cd "$REPO/web" && TRACE_TURNS_IDLE_CLOSE_MS=1000 pnpm -s seed --slug "$SLUG" --turns "$TURNS" --drain 4) \
  >"$OUT/seed.log" 2>&1 || fail "seed (see $OUT/seed.log)"
grep -E '^ +(project|sent|stored|drained|agent health):' "$OUT/seed.log" | sed 's/^ */  /'
PROJECT_ID=$(sed -n 's/^ *project \([0-9a-f-]*\)$/\1/p' "$OUT/seed.log")
[[ -n $PROJECT_ID ]] || fail "no project id in the seed output"
TRACE_ID=$(docker exec "$DB_CONTAINER" psql -U ratel -d ratel -Atc \
  "select trace_id from otel_spans where project_id = '$PROJECT_ID' and parent_span_id is null order by trace_id limit 1")
[[ -n $TRACE_ID ]] || fail "no root span stored"
ok "project $PROJECT_ID, trace $TRACE_ID ($(elapsed))"

# ---- 4. MCP key -------------------------------------------------------------------------------

step 4/7 "Project API key for MCP"
MCP_KEY=$(cd "$REPO/web" && pnpm -s exec tsx "$SKILL_DIR/mint-key.mts" "$SLUG" 2>>"$OUT/mint-key.log" | tail -1)
[[ $MCP_KEY == rtl_* ]] || fail "no key minted (see $OUT/mint-key.log)"
ok "minted ${MCP_KEY:0:8}… (throwaway, dies with the container)"

# ---- 5. app -----------------------------------------------------------------------------------

step 5/7 "next dev"
WEB_PORT=$(free_port)
(cd "$REPO/web" && BASE_URL="http://localhost:$WEB_PORT" PORT="$WEB_PORT" exec pnpm dev --port "$WEB_PORT") \
  >"$OUT/dev.log" 2>&1 &
DEV_PID=$!
disown "$DEV_PID" # cleanup() stops it; no job-control notice when it does
wait_until 180 curl -sf "http://127.0.0.1:$WEB_PORT/api/health" || fail "app not healthy in 180s (see $OUT/dev.log)"
ok "http://localhost:$WEB_PORT $(curl -s "http://127.0.0.1:$WEB_PORT/api/health") ($(elapsed))"

# ---- 6. MCP over HTTP -------------------------------------------------------------------------

SINCE=$(python3 -c 'import datetime;print((datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(days=29)).strftime("%Y-%m-%dT%H:%M:%SZ"))')

step 6/7 "MCP over HTTP: POST /api/mcp"
echo "  get_cost_by_day {since: $SINCE}"
mcp_call get_cost_by_day "{\"since\":\"$SINCE\"}"
jq -r '.data as $d | "    source \($d.source), \($d.days) days, \([$d.series[].runs] | add) runs, $\([$d.series[].costUsd] | add * 100 | round / 100) total",
  "    last 3 days:", ($d.series[-3:][] | "      \(.day)  runs \(.runs)  cost $\(.costUsd)  output tokens \(.outputTokens)")' \
  "$OUT/mcp-get_cost_by_day.json"
[[ $(jq '.data.days' "$OUT/mcp-get_cost_by_day.json") -gt 0 ]] || fail "get_cost_by_day returned no days"
ok "get_cost_by_day"

echo "  run_rql \"$RQL\""
mcp_call run_rql "$(jq -nc --arg text "$RQL" --arg since "$SINCE" '{text:$text,since:$since}')"
jq -r '.data | "    " + ([.columns[].name] | join("  |  ")), (.rows[] | "    " + (map(tostring) | join("  |  ")))' \
  "$OUT/mcp-run_rql.json"
[[ $(jq '.data.rows | length' "$OUT/mcp-run_rql.json") -gt 0 ]] || fail "run_rql returned no rows"
ok "run_rql"

# ---- 7. browser -------------------------------------------------------------------------------

step 7/7 "Browser: first-run login, Agent health and a trace page"
# The OSS console sends each page to /setup while no account exists (ADR-0027). The boot prints a
# one-time setup link to the log; the script makes the first admin there, as a new install's user.
# Every account of the OSS edition is in the local organization, so it sees the seeded project.
# The password is generated here, used once, and never printed or written to $OUT.
wait_until 60 grep -q 'Login: this install has no admin yet' "$OUT/dev.log" ||
  fail "no setup link in the log (see $OUT/dev.log)"
SETUP_TOKEN=$(sed -n 's/.*\/setup?token=\([A-Za-z0-9_-]*\).*/\1/p' "$OUT/dev.log" | tail -1)
[[ -n $SETUP_TOKEN ]] || fail "no setup token in the log (see $OUT/dev.log)"
ADMIN_EMAIL="verify@example.com"
ADMIN_PASSWORD=$(openssl rand -base64 24)
ab set viewport 1440 900 >/dev/null
ab open "http://localhost:$WEB_PORT/setup?token=$SETUP_TOKEN" >/dev/null || fail "open setup"
ab wait 'input[name="password"]' >/dev/null || fail "setup page shows no form"
ab fill 'input[name="name"]' -- "Verify" >/dev/null
ab fill 'input[name="email"]' -- "$ADMIN_EMAIL" >/dev/null
ab fill 'input[name="password"]' -- "$ADMIN_PASSWORD" >/dev/null
ab fill 'input[name="confirm"]' -- "$ADMIN_PASSWORD" >/dev/null
unset ADMIN_PASSWORD
ab click 'button[type="submit"]' >/dev/null || fail "submit setup"
ab wait --fn '!location.pathname.startsWith("/setup")' >/dev/null || fail "setup did not sign in"
ACCOUNTS=$(docker exec "$DB_CONTAINER" psql -U ratel -d ratel -Atc \
  "select count(*) from local_accounts where email = '$ADMIN_EMAIL' and role = 'admin'")
[[ $ACCOUNTS == 1 ]] || fail "no admin account after setup"
ok "signed in as the first admin, $ADMIN_EMAIL ($(elapsed))"

ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/health?days=30" >/dev/null || fail "open health"
# The score panel (its ring and headline carry the label), or the Health score section of a gap.
ab wait --fn 'document.querySelector("section[aria-label=\"Health score\"]") !== null || document.body.innerText.includes("Health score")' >/dev/null ||
  fail "health page shows no score"
ab screenshot "$OUT/agent-health.png" >/dev/null || fail "health screenshot"
ok "Agent health: $(ab get text main | grep -oE '[0-9]+ turns through OpenTelemetry' | head -1) -> $OUT/agent-health.png"

ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/traces/$TRACE_ID" >/dev/null || fail "open trace"
ab wait --text "Timeline" >/dev/null || fail "trace page shows no timeline"
ab screenshot "$OUT/trace.png" >/dev/null || fail "trace screenshot"
ok "trace $TRACE_ID -> $OUT/trace.png"

RESULT=PASS
