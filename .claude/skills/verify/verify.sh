#!/usr/bin/env bash
# Smoke test of the Ratel platform (web/, OSS edition) from end to end:
#   1. a throwaway Postgres and a throwaway ClickHouse in Docker on free ports
#   2. the migrations
#   3. the Site Copilot seed (OTLP spans through the real traces route) and its drain ticks
#   4. a project API key for MCP
#   5. `next dev` on a free port
#   6. two MCP tools over HTTP: get_cost_by_day and run_rql
#   7. the first-run login (the /setup page, as a new install's admin), then screenshots of the
#      Agent health page and of one trace page
# Ends with PASS or FAIL and stops what it started. Never runs a test suite.
#
#   .claude/skills/verify/verify.sh [--keep] [--turns N] [--no-browser] [--sandboxes] [--sandbox] [--incident]
#                                   [--slack-chart] [--investigation]
#
#   --keep       leave the app and the database up at the end (prints how to stop them)
#   --sandboxes  turn on local sandboxes: the local Docker provider, evals and a callback address
#                that a sandbox reaches (development only; never a production setting)
#   --turns N    turns to seed (default 200: enough for a 30-day health reading)
#   --no-browser skip step 7 (CI has no agent-browser)
#   --sandbox    also seed the sandbox `support-bot` (versions of a pull request, a branch, a commit
#                and a dirty commit, a repeat of the first and the last, two runs), call
#                sandbox_list, and screenshot the Playground:
#                the version list, a reply, two compared lanes and a narrow screen (FF_EVALS=1)
#   --alerts     also make an alert rule through MCP (p95 latency above 500 ms over a day), call
#                get_alert_traces, run its RQL, wait for the rule to fire, and screenshot the alert
#                page, its matching traces on the Traces page and in Explore (RTL-2424)
#   --incident   also make an alert that fires (p95 latency above 500 ms over a day, a dashboard
#                pinned), check list_incidents and get_incident, screenshot the open incident on the
#                alert page, the incident page and its Open in Explore, then make the rule recover,
#                print the Slack text of the fire and the recovery, and screenshot the resolved
#                incident (RTL-2425, RTL-2426)
#   --slack-chart a Slack app connection, a channel and a rule of the metric form that fires, with
#                Slack replaced by a local fake (fake-slack.mjs, SLACK_URL); checks that the alert
#                posts its text, then its chart by the files upload flow, and saves the PNG
#   --mcp-evals  also seed an MCP server with a Dockerfile, build its image, read its tools, and run
#                an eval of direct calls on real containers through MCP: a good call, a call to a
#                permitted host, a refused production host and a tool that can write. Screenshots of
#                the page of the server and of the run (with --sandboxes; development only)
#   --mcp-agent  --mcp-evals, and an eval of agent tasks: the reference agent on the real model of
#                ANTHROPIC_API_KEY (some cents), with a tool result that tries to give it orders
#   --agent-feedback  also send the traces of an agent that reports problems with its own tools
#                (FF_AGENT_FEEDBACK=1), call list_agent_feedback, and screenshot the Agent feedback
#                page and the trace of a report (RTL-2543)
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
CH_CONTAINER="ratel-verify-ch-$STAMP-$$"
BROWSER=1
SANDBOXES=0
SANDBOX_DEPLOYMENT="verify-$$"
SANDBOX=0
INCIDENT=0
ALERTS=0
SLACK_CHART=0
AGENT_FEEDBACK=0
MCP_EVALS=0
MCP_AGENT=0
SLACK_PID=""
INVESTIGATION=0
FAKE_PID=""
DEV_PID=""
STARTED_AT=$(date +%s)
RESULT="FAIL"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --keep) KEEP=1; shift ;;
    --turns) TURNS="$2"; shift 2 ;;
    --no-browser) BROWSER=0; shift ;;
    --sandboxes) SANDBOXES=1; shift ;;
    --sandbox) SANDBOX=1; shift ;;
    --incident) INCIDENT=1; shift ;;
    # The agent's investigation of the incident (FF_ALERT_INVESTIGATION), on a fake model and Slack.
    --investigation) INCIDENT=1; INVESTIGATION=1; shift ;;
    --alerts) ALERTS=1; shift ;;
    --slack-chart) SLACK_CHART=1; shift ;;
    --agent-feedback) AGENT_FEEDBACK=1; export FF_AGENT_FEEDBACK=1; shift ;;
    --mcp-evals) MCP_EVALS=1; SANDBOXES=1; shift ;;
    --mcp-agent) MCP_AGENT=1; MCP_EVALS=1; SANDBOXES=1; shift ;;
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
    echo "kept: app http://localhost:${WEB_PORT:-?}  database $DB_CONTAINER  clickhouse $CH_CONTAINER"
    echo "stop: kill $DEV_PID; docker rm -f $DB_CONTAINER $CH_CONTAINER; agent-browser --session $BROWSER_SESSION close"
    if [[ $SANDBOXES == 1 ]]; then
      echo "      docker rm -f \$(docker ps -aq --filter label=ratel-deployment=$SANDBOX_DEPLOYMENT)"
    fi
  else
    if [[ $BROWSER == 1 ]]; then agent-browser --session "$BROWSER_SESSION" close >/dev/null 2>&1 || true; fi
    [[ -n $DEV_PID ]] && kill_tree "$DEV_PID"
    [[ -n $SLACK_PID ]] && kill "$SLACK_PID" 2>/dev/null
    [[ -n $FAKE_PID ]] && kill "$FAKE_PID" 2>/dev/null
    docker rm -f "$DB_CONTAINER" >/dev/null 2>&1 || true
    docker rm -f "$CH_CONTAINER" >/dev/null 2>&1 || true
    # The sandbox VMs of this run (`--sandboxes`): only the ones with this run's deployment label.
    if [[ $SANDBOXES == 1 ]]; then
      docker ps -aq --filter "label=ratel-deployment=$SANDBOX_DEPLOYMENT" | xargs docker rm -f >/dev/null 2>&1 || true
    fi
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

psql_at() { docker exec "$DB_CONTAINER" psql -U ratel -d ratel -Atc "$1"; }
ch_at() { docker exec "$CH_CONTAINER" clickhouse-client --user ratel --password ratel --database ratel --query "$1"; }

# The six Postgres tables that held the trace data before ClickHouse alone stored it (decision
# events-move): empty until a later release drops them (decision drop-later), then dropped.
ONLY_TABLES=(otel_spans otel_logs otel_trace_summaries trace_scores trace_events trace_event_hits)

# ---- 1. database ------------------------------------------------------------------------------

step 1/8 "Postgres and ClickHouse in Docker"
TOOLS=(docker pnpm jq curl python3)
[[ $BROWSER == 1 ]] && TOOLS+=(agent-browser)
for tool in "${TOOLS[@]}"; do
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
# Only the throwaway ClickHouse below: never one from the shell. ClickHouse is required.
unset CLICKHOUSE_URL CLICKHOUSE_USER CLICKHOUSE_PASSWORD CLICKHOUSE_DATABASE CLICKHOUSE_CLUSTER \
  CLICKHOUSE_RQL_PASSWORD

CH_PORT=$(free_port)
  # Access management: the migration creates the RQL user.
docker run -d --rm --name "$CH_CONTAINER" --ulimit nofile=262144:262144 \
  -e CLICKHOUSE_USER=ratel -e CLICKHOUSE_PASSWORD=ratel -e CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1 \
  -p "127.0.0.1:$CH_PORT:8123" --tmpfs /var/lib/clickhouse clickhouse/clickhouse-server:25.8-alpine >/dev/null ||
  fail "docker run clickhouse"
wait_until 90 curl -sf "http://127.0.0.1:$CH_PORT/ping" || fail "ClickHouse not ready in 90s"
export CLICKHOUSE_URL="http://127.0.0.1:$CH_PORT"
export CLICKHOUSE_USER=ratel
export CLICKHOUSE_PASSWORD=ratel
export CLICKHOUSE_RQL_PASSWORD="$(openssl rand -hex 16)"
ok "$CH_CONTAINER on 127.0.0.1:$CH_PORT ($(elapsed))"

# ---- 2. migrations ----------------------------------------------------------------------------

step 2/8 "Migrations"
(cd "$REPO/web" && pnpm -s migrate) >"$OUT/migrate.log" 2>&1 || fail "migrate (see $OUT/migrate.log)"
ok "schema up to date ($(elapsed))"

# ---- 3. seed ----------------------------------------------------------------------------------

step 3/8 "Seed Site Copilot: $TURNS turns over 30 days, 4 drain ticks"
# The idle close of 1 s lets the last tick close the open turns, so health has a full reading.
(cd "$REPO/web" && TRACE_TURNS_IDLE_CLOSE_MS=1000 pnpm -s seed --slug "$SLUG" --turns "$TURNS" --drain 4) \
  >"$OUT/seed.log" 2>&1 || fail "seed (see $OUT/seed.log)"
grep -E '^ +(project|sent|stored|drained|agent health):' "$OUT/seed.log" | sed 's/^ */  /'
PROJECT_ID=$(sed -n 's/^ *project \([0-9a-f-]*\)$/\1/p' "$OUT/seed.log")
[[ -n $PROJECT_ID ]] || fail "no project id in the seed output"
TRACE_ID=$(ch_at "SELECT trace_id FROM spans FINAL WHERE project_id = '$PROJECT_ID' AND parent_span_id IS NULL ORDER BY trace_id LIMIT 1")
[[ -n $TRACE_ID ]] || fail "no root span stored"
ok "project $PROJECT_ID, trace $TRACE_ID ($(elapsed))"

# ---- 4. MCP key -------------------------------------------------------------------------------

step 4/8 "Project API key for MCP"
MCP_KEY=$(cd "$REPO/web" && pnpm -s exec tsx "$SKILL_DIR/mint-key.mts" "$SLUG" 2>>"$OUT/mint-key.log" | tail -1)
[[ $MCP_KEY == rtl_* ]] || fail "no key minted (see $OUT/mint-key.log)"
ok "minted ${MCP_KEY:0:8}… (throwaway, dies with the container)"

if [[ $SANDBOX == 1 ]]; then
  # Sandboxes are behind the `evals` switch. No provider: the Playground shows the versions and
  # the runs, and a new message cannot start.
  export FF_EVALS=1
  SANDBOX_NAME=$(cd "$REPO/web" && pnpm -s exec tsx "$SKILL_DIR/seed-sandbox.mts" "$SLUG" 2>>"$OUT/seed-sandbox.log" | tail -1)
  [[ $SANDBOX_NAME == support-bot ]] || fail "no sandbox seeded (see $OUT/seed-sandbox.log)"
  ok "sandbox $SANDBOX_NAME: 6 ready versions (2 repeats), 2 runs"
fi

if [[ $SLACK_CHART == 1 ]]; then
  # Slack is a local fake: the app's Web API calls and the upload go to it (SLACK_URL).
  SLACK_PORT=$(free_port)
  node "$SKILL_DIR/fake-slack.mjs" "$SLACK_PORT" "$OUT" >"$OUT/fake-slack.log" 2>&1 &
  SLACK_PID=$!
  disown "$SLACK_PID"
  export SLACK_URL="http://127.0.0.1:$SLACK_PORT"
  # Seals the fake bot token for the seed and the app of this run; new on each run, never printed.
  export RATEL_SECRET_KEY="$(openssl rand -hex 32)"
  RULE_ID=$(cd "$REPO/web" && pnpm -s exec tsx "$SKILL_DIR/seed-slack-alert.mts" "$SLUG" 2>>"$OUT/seed-slack-alert.log" | tail -1)
  [[ $RULE_ID =~ ^[0-9a-f-]{36}$ ]] || fail "no Slack alert seeded (see $OUT/seed-slack-alert.log)"
  ok "fake Slack on $SLACK_URL; rule $RULE_ID (latency p95 above 1 s over 1 day) -> channel C0VERIFY01"
fi

if [[ $INVESTIGATION == 1 ]]; then
  # A fake Anthropic API and a fake Slack on one local port: no real key, no real workspace. The
  # shell's own keys never reach this app.
  FAKE_PORT=$(free_port)
  python3 "$SKILL_DIR/fake-services.py" "$FAKE_PORT" "$OUT/fake-slack.jsonl" >"$OUT/fake-services.log" 2>&1 &
  FAKE_PID=$!
  disown "$FAKE_PID"
  wait_until 20 curl -sf "http://127.0.0.1:$FAKE_PORT/_slack" || fail "fake services not up"
  unset ANTHROPIC_BACKEND ANTHROPIC_DEMO_API_KEY AWS_BEARER_TOKEN_BEDROCK OPENAI_API_KEY MODEL_PROVIDER
  export ANTHROPIC_API_KEY="verify-fake-key"
  export ANTHROPIC_BASE_URL="http://127.0.0.1:$FAKE_PORT/v1"
  export SLACK_URL="http://127.0.0.1:$FAKE_PORT"
  export RATEL_SECRET_KEY="$(openssl rand -hex 32)"
  export FF_ALERT_INVESTIGATION=1
  DESTINATION_ID=$(cd "$REPO/web" && pnpm -s exec tsx "$SKILL_DIR/seed-slack.mts" "$SLUG" 2>>"$OUT/seed-slack.log" | tail -1)
  [[ $DESTINATION_ID =~ ^[0-9a-f-]{36}$ ]] || fail "no Slack destination seeded (see $OUT/seed-slack.log)"
  ok "fake model and Slack on 127.0.0.1:$FAKE_PORT, FF_ALERT_INVESTIGATION=1, destination #verify-alerts"
fi

# ---- 5. app -----------------------------------------------------------------------------------

step 5/8 "next dev"
WEB_PORT=$(free_port)
if [[ $SANDBOXES == 1 ]]; then
  # Local sandboxes (the local Docker provider, `views/sandboxes`): for development only. The
  # provider refuses to run when NODE_ENV is production. A sandbox reaches the app on the host
  # through host.docker.internal. One bundle folder for the web and a worker, when one runs apart.
  export SANDBOX_PROVIDER=local-docker
  export SANDBOX_DEPLOYMENT_ID="$SANDBOX_DEPLOYMENT"
  export SANDBOX_SECRETS_KEY="$(openssl rand -base64 32)"
  export SANDBOX_CALLBACK_URL="http://host.docker.internal:$WEB_PORT"
  export SANDBOX_BUNDLE_DIR="$OUT/sandbox-bundles"
  export FF_EVALS=true
  # The local provider applies no network policy of the VM: the gateway of the run is the only gate.
  [[ $MCP_EVALS == 1 ]] && export MCP_EVALS_ON_LOCAL_DOCKER=1
  if [[ $MCP_AGENT == 1 ]]; then
    [[ -n ${ANTHROPIC_API_KEY:-} ]] || fail "--mcp-agent needs ANTHROPIC_API_KEY"
  elif [[ $MCP_EVALS == 1 ]]; then
    unset ANTHROPIC_API_KEY OPENAI_API_KEY
  fi
  mkdir -p "$SANDBOX_BUNDLE_DIR"
  docker info >/dev/null 2>&1 || fail "--sandboxes needs a running Docker daemon"
  ok "local sandboxes: provider local-docker, deployment $SANDBOX_DEPLOYMENT, callback $SANDBOX_CALLBACK_URL, bundles $SANDBOX_BUNDLE_DIR"
fi
(cd "$REPO/web" && BASE_URL="http://localhost:$WEB_PORT" PORT="$WEB_PORT" exec pnpm dev --port "$WEB_PORT") \
  >"$OUT/dev.log" 2>&1 &
DEV_PID=$!
disown "$DEV_PID" # cleanup() stops it; no job-control notice when it does
wait_until 180 curl -sf "http://127.0.0.1:$WEB_PORT/api/health" || fail "app not healthy in 180s (see $OUT/dev.log)"
ok "http://localhost:$WEB_PORT $(curl -s "http://127.0.0.1:$WEB_PORT/api/health") ($(elapsed))"

# The summary sweep reads a span from ClickHouse once it is a minute old
# (CLICKHOUSE_VISIBILITY_LAG_MS), so the traces of the seed have a summary a minute or so later. The
# app's drain runs the sweep.
has_summaries() { [[ $(ch_at "SELECT count() FROM traces FINAL WHERE project_id = '$PROJECT_ID'") -gt 0 ]]; }
wait_until 240 has_summaries || fail "no trace summary in ClickHouse in 240s (see $OUT/dev.log)"
ok "trace summaries in ClickHouse ($(elapsed))"

# ---- 6. MCP over HTTP -------------------------------------------------------------------------

SINCE=$(python3 -c 'import datetime;print((datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(days=29)).strftime("%Y-%m-%dT%H:%M:%SZ"))')

step 6/8 "MCP over HTTP: POST /api/mcp"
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

if [[ $SANDBOX == 1 ]]; then
  echo "  sandbox_list {}"
  mcp_call sandbox_list '{}'
  jq -r '.data.sandboxes[].versions[] | "    \(.label)"' "$OUT/mcp-sandbox_list.json"
  [[ $(jq -r '.data.sandboxes[0].versions[0].label' "$OUT/mcp-sandbox_list.json") == "fix/refund-once (#123 "* ]] ||
    fail "sandbox_list does not name the pull request of the newest version"
  # Two CI runs of one pull request head: only the version id tells them apart.
  [[ $(jq -r '.data.sandboxes[0].versions[0].label' "$OUT/mcp-sandbox_list.json") != \
    $(jq -r '.data.sandboxes[0].versions[1].label' "$OUT/mcp-sandbox_list.json") ]] ||
    fail "sandbox_list gives two versions the same label"
  ok "sandbox_list"
fi

if [[ $INCIDENT == 1 ]]; then
  # An alert that fires on the seed opens an incident; the next drain tick evaluates it. The p95
  # latency of a day is over 500 ms on the seed, and the rule's check keeps the traces of 500 ms or
  # more: the incident's matching traces.
  echo "  list_dashboards {}"
  mcp_call list_dashboards '{}'
  DASHBOARD_ID=$(jq -r '.data.dashboards[0].id' "$OUT/mcp-list_dashboards.json")
  [[ $DASHBOARD_ID != null ]] || fail "list_dashboards gave no dashboard to pin"
  echo "  change_alert create: p95 latency above 500 ms over a day, pinning $(jq -r '.data.dashboards[0].name' "$OUT/mcp-list_dashboards.json")"
  DESTINATIONS=$(jq -nc --arg id "${DESTINATION_ID:-}" 'if $id == "" then [] else [$id] end')
  mcp_call change_alert "$(jq -nc --arg d "$DASHBOARD_ID" --argjson dest "$DESTINATIONS" '{action:"create",alert:{name:"Verify: slow turns",
    query:{version:1,kind:"metric",measures:[{measure:"latency",aggregation:"p95"}]},
    operator:"above",threshold:500,windowMinutes:1440,dashboardIds:[$d],destinationIds:$dest}}')"
  INCIDENT_ALERT_ID=$(jq -r '.data.alertId' "$OUT/mcp-change_alert.json")
  echo "  waiting for the evaluator (one drain tick a minute)"
  for _ in $(seq 1 60); do
    mcp_call list_incidents "$(jq -nc --arg id "$INCIDENT_ALERT_ID" '{alertId:$id}')"
    [[ $(jq '.data.open' "$OUT/mcp-list_incidents.json") -ge 1 ]] && break
    sleep 5
  done
  [[ $(jq '.data.open' "$OUT/mcp-list_incidents.json") -ge 1 ]] || fail "no incident opened"
  INCIDENT_ID=$(jq -r '.data.incidents[0].id' "$OUT/mcp-list_incidents.json")
  jq -r '.data.summary | "    " + .' "$OUT/mcp-list_incidents.json"
  mcp_call get_incident "$(jq -nc --arg id "$INCIDENT_ID" '{incidentId:$id}')"
  cp "$OUT/mcp-get_incident.json" "$OUT/mcp-get_incident-open.json"
  jq -r '.data.incident | "    status \(.status), fired at \(.fireValueText), peak \(.peakValueText), opened \(.openedAt)",
    "    window \(.since) to \(.until)", "    page     \(.href)", "    matching \(.matchingTracesHref)",
    "    explore  \(.exploreHref)"' "$OUT/mcp-get_incident.json"
  jq -r '.data.timeline[] | "    timeline: \(.kind) at \(.at) \(.valueText // "")"' "$OUT/mcp-get_incident.json"
  jq -r '.data.related[] | "    related dashboard: \(.name) (\(.reason)): \(.href)"' "$OUT/mcp-get_incident.json"
  [[ $(jq -r '.data.related[0].id' "$OUT/mcp-get_incident.json") == "$DASHBOARD_ID" ]] ||
    fail "get_incident does not show the pinned dashboard first"
  [[ $(jq -r '.data.incident.matchingTracesHref' "$OUT/mcp-get_incident.json") == *minDurationMs=500* ]] ||
    fail "get_incident: the matching traces do not keep the traces of 500 ms or more"
  [[ $(jq -r '.data.related[0].href' "$OUT/mcp-get_incident.json") == *range=exact* ]] ||
    fail "get_incident: a related dashboard does not open on the incident's window"
  ok "an alert that fires opens an incident, with its page, its links and its pinned dashboard first"
  if [[ $INVESTIGATION == 1 ]]; then
    # The event triage runs once the trigger's 5-minute window closes, then the drain replies.
    echo "  waiting for the agent's investigation (the trigger window is 5 minutes)"
    for _ in $(seq 1 150); do
      mcp_call get_incident "$(jq -nc --arg id "$INCIDENT_ID" '{incidentId:$id}')"
      [[ $(jq -r '.data.investigation.status // "none"' "$OUT/mcp-get_incident.json") =~ ^(done|failed|skipped)$ ]] && break
      sleep 5
    done
    cp "$OUT/mcp-get_incident.json" "$OUT/mcp-get_incident-investigation.json"
    jq -r '.data.investigation | "    investigation \(.status), thread \(.threadHref)", "    finding: \(.summary)",
      (.cards[] | "    card: \(.kind) \(.title)")' "$OUT/mcp-get_incident.json"
    [[ $(jq -r '.data.investigation.status' "$OUT/mcp-get_incident.json") == done ]] ||
      fail "the investigation did not end done (see $OUT/dev.log)"
    [[ $(jq '.data.investigation.cards | length' "$OUT/mcp-get_incident.json") -ge 1 ]] ||
      fail "the investigation links no card"
    ok "get_incident shows the agent's finding and its card"
    slack_replied() {
      curl -sf "http://127.0.0.1:$FAKE_PORT/_slack" >"$OUT/fake-slack.json" &&
        [[ $(jq '[.[] | select(.thread_ts != null)] | length' "$OUT/fake-slack.json") -ge 1 ]]
    }
    wait_until 150 slack_replied || fail "no reply in the Slack thread (see $OUT/fake-slack.json)"
    ALERT_TS=$(jq -r '[.[] | select(.thread_ts == null and (.text | test("Alert")))][0].ts' "$OUT/fake-slack.json")
    jq -r '.[] | "    slack \(.channel) ts \(.ts) thread_ts \(.thread_ts // "-"): \(.text | split("\n")[0])"' "$OUT/fake-slack.json"
    [[ $(jq --arg ts "$ALERT_TS" '[.[] | select(.thread_ts == $ts)] | length' "$OUT/fake-slack.json") == 1 ]] ||
      fail "the finding is not one reply in the thread of the alert message"
    jq -r --arg ts "$ALERT_TS" '.[] | select(.thread_ts == $ts) | .text | split("\n")[] | "      " + .' "$OUT/fake-slack.json"
    ok "the finding is one reply in the thread of the alert message"
  fi
fi

if [[ $ALERTS == 1 ]]; then
  # RTL-2424: a rule's matching traces. The p95 latency of a day is over 500 ms on the seed, so the
  # rule fires on the next drain tick of `next dev`, and its check keeps the traces of 500 ms or more.
  echo "  change_alert {create: p95 latency above 500 ms over a day}"
  mcp_call change_alert '{"action":"create","alert":{"name":"Slow turns","query":{"version":1,"kind":"metric","measures":[{"measure":"latency","aggregation":"p95"}]},"operator":"above","threshold":500,"windowMinutes":1440}}'
  ALERT_ID=$(jq -r '.data.alertId' "$OUT/mcp-change_alert.json")
  echo "  get_alert_traces {alertId: $ALERT_ID}"
  mcp_call get_alert_traces "$(jq -nc --arg id "$ALERT_ID" '{alertId:$id}')"
  jq -r '.data | "    \(.summary)", "    traces:  \(.tracesHref)", "    rql:     \(.rql | gsub("\n"; " "))"' \
    "$OUT/mcp-get_alert_traces.json"
  [[ $(jq -r '.data.tracesHref' "$OUT/mcp-get_alert_traces.json") == *minDurationMs=500* ]] ||
    fail "get_alert_traces: the Traces link does not keep the traces of 500 ms or more"
  ALERT_FROM=$(jq -r '.data.since' "$OUT/mcp-get_alert_traces.json")
  ALERT_TO=$(jq -r '.data.until' "$OUT/mcp-get_alert_traces.json")
  cp "$OUT/mcp-run_rql.json" "$OUT/mcp-run_rql-main.json"
  mcp_call run_rql "$(jq -nc --arg text "$(jq -r '.data.rql' "$OUT/mcp-get_alert_traces.json")" \
    --arg since "$ALERT_FROM" --arg until "$ALERT_TO" '{text:$text,since:$since,until:$until}')"
  mv "$OUT/mcp-run_rql.json" "$OUT/mcp-run_rql-alert.json"
  mv "$OUT/mcp-run_rql-main.json" "$OUT/mcp-run_rql.json"
  MATCHING=$(jq '.data.rows | length' "$OUT/mcp-run_rql-alert.json")
  SLOWEST=$(jq '[.data.rows[][2]] | min' "$OUT/mcp-run_rql-alert.json")
  echo "    $MATCHING matching traces, the fastest of them $SLOWEST ms"
  [[ $MATCHING -gt 0 ]] || fail "the matching traces' RQL returned no rows"
  python3 -c "import sys; sys.exit(0 if float('$SLOWEST') >= 500 else 1)" ||
    fail "a matching trace is faster than the threshold"
  ok "get_alert_traces"
  echo "  waiting for the rule to fire (the drain runs each minute)"
  fired() {
    mcp_call get_alert "$(jq -nc --arg id "$ALERT_ID" '{alertId:$id}')" >/dev/null &&
      [[ $(jq '[.data.history[] | select(.message == "fire")] | length' "$OUT/mcp-get_alert.json") -gt 0 ]] ||
      { sleep 5; return 1; }
  }
  wait_until 180 fired || fail "the rule did not fire (see $OUT/dev.log)"
  jq -r '.data.history[] | select(.message == "fire") | "    fired at \(.at), value \(.valueText): \(.tracesHref)"' \
    "$OUT/mcp-get_alert.json"
  ok "the rule fired, with its matching traces"
fi

if [[ $SLACK_CHART == 1 ]]; then
  echo "  Slack alert: wait for the drain tick to fire the rule and deliver it"
  shared() { grep -q '"call":"files.completeUploadExternal"' "$OUT/slack-calls.jsonl"; }
  wait_until 240 shared || fail "no chart shared in Slack in 240s (see $OUT/dev.log, $OUT/slack-calls.jsonl)"
  jq -r '"    \(.call)" + (if .call == "upload" then "  \(.contentType), \(.bytes) bytes"
    elif .call == "files.getUploadURLExternal" then "  filename=\(.params.filename) length=\(.params.length)"
    elif .call == "files.completeUploadExternal" then "  channel_id=\(.params.channel_id) files=\(.params.files)"
    else "  channel=\(.params.channel)" end)' "$OUT/slack-calls.jsonl"
  CALLS=$(jq -r '.call' "$OUT/slack-calls.jsonl" | paste -sd, -)
  [[ $CALLS == "chat.postMessage,conversations.info,conversations.join,files.getUploadURLExternal,upload,files.completeUploadExternal" ]] ||
    fail "Slack calls out of order: $CALLS"
  [[ $(jq -r 'select(.call == "files.completeUploadExternal") | .params.channel_id' "$OUT/slack-calls.jsonl") == C0VERIFY01 ]] ||
    fail "the chart was not shared in the alert's channel"
  [[ $(head -c 8 "$OUT/slack-chart.png" | od -An -tx1 | tr -d ' \n') == 89504e470d0a1a0a ]] ||
    fail "the upload is not a PNG"
  jq -r 'select(.call == "chat.postMessage") | .params.text' "$OUT/slack-calls.jsonl" | sed 's/^/    | /'
  ok "Slack: the text, then the chart ($(wc -c <"$OUT/slack-chart.png" | tr -d ' ') bytes) -> $OUT/slack-chart.png"
fi

if [[ $AGENT_FEEDBACK == 1 ]]; then
  FEEDBACK_TRACE=$(node "$SKILL_DIR/send-agent-feedback.mjs" "http://127.0.0.1:$WEB_PORT" "$MCP_KEY") ||
    fail "the feedback traces were not taken"
  echo "  list_agent_feedback {}"
  mcp_call list_agent_feedback "{}"
  jq -r '.data | "    \(.summary)", (.targets[] | "    \(.count)  \(.target.name // "no tool named")"),
    (.items[] | "    \(.at)  \(.tool) of \(.server // "-"): \(.message // "text withheld")")' \
    "$OUT/mcp-list_agent_feedback.json"
  # Nine calls were sent: three of them are no agent feedback.
  [[ $(jq '.data.total' "$OUT/mcp-list_agent_feedback.json") == 6 ]] || fail "list_agent_feedback does not return 6 reports"
  ok "list_agent_feedback"
fi

if [[ $MCP_EVALS == 1 ]]; then
  SERVER_ID=$(cd "$REPO/web" && pnpm -s exec tsx "$SKILL_DIR/seed-mcp-server.mts" "$SLUG" 2>>"$OUT/seed-mcp-server.log" | tail -1)
  [[ $SERVER_ID =~ ^[0-9a-f-]{36}$ ]] || fail "no MCP server seeded (see $OUT/seed-mcp-server.log)"
  # A production trace of the server, through the traces route: it calls www.iana.org.
  NOW_NS=$(($(date +%s) - 3600))000000000
  curl -sf -X POST "http://127.0.0.1:$WEB_PORT/api/v1/traces" -H "authorization: Bearer $MCP_KEY" \
    -H 'content-type: application/json' -d "$(jq -nc --arg at "$NOW_NS" '{resourceSpans:[{
      resource:{attributes:[{key:"service.name",value:{stringValue:"orders"}}]},
      scopeSpans:[{scope:{name:"http"},spans:[{traceId:("f"*32),spanId:("f"*16),name:"GET",kind:3,
        startTimeUnixNano:$at,endTimeUnixNano:$at,
        attributes:[{key:"url.full",value:{stringValue:"https://www.iana.org/orders"}}]}]}]}]}')" >/dev/null ||
    fail "the production trace was not taken"
  # A production turn of an agent that called the server: a person asked, and get_order answered.
  # In a variable: bash 3 reads the quotes of the program wrong inside "$(…)".
  TURN=$(jq -nc --arg at "$NOW_NS" '
      def attr($k; $v): {key:$k,value:{stringValue:$v}};
      def said($role; $text): {role:$role,parts:[{type:"text",content:$text}]};
      def span($id; $name; $attributes): {traceId:("e"*32),spanId:($id*16),name:$name,kind:1,
        startTimeUnixNano:$at,endTimeUnixNano:$at,attributes:$attributes};
      ([said("user"; "Is my order A200 late?")] | tojson) as $asked |
      ([said("assistant"; "Yes, order A200 is late.")] | tojson) as $answer |
      {resourceSpans:[{resource:{attributes:[attr("service.name"; "support-bot")]},
        scopeSpans:[{scope:{name:"support-bot"},spans:[
          (span("a"; "invoke_agent support-bot"; [attr("gen_ai.operation.name"; "invoke_agent"),
            attr("gen_ai.agent.name"; "support-bot"), attr("gen_ai.conversation.id"; "verify-orders"),
            attr("gen_ai.input.messages"; $asked), attr("gen_ai.output.messages"; $answer)])),
          (span("b"; "execute_tool mcp__orders__get_order"; [attr("gen_ai.operation.name"; "execute_tool"),
            attr("gen_ai.conversation.id"; "verify-orders"),
            attr("gen_ai.tool.name"; "mcp__orders__get_order"),
            attr("gen_ai.tool.call.arguments"; "{\"id\":\"A200\"}"),
            attr("gen_ai.tool.call.result"; "{\"id\":\"A200\",\"state\":\"late\"}")])
            + {parentSpanId:("a"*16)})]}]}]}')
  curl -sf -X POST "http://127.0.0.1:$WEB_PORT/api/v1/traces" -H "authorization: Bearer $MCP_KEY" \
    -H 'content-type: application/json' -d "$TURN" >/dev/null ||
    fail "the production turn was not taken"
  server_arg() { jq -nc --arg id "$SERVER_ID" "$1 + {serverId:\$id}"; }
  server_is() {
    mcp_call evals_server_get "$(server_arg '{}')"
    [[ $(jq -r "$1" "$OUT/mcp-evals_server_get.json") == true ]]
  }
  echo "  evals_server_list {}"
  mcp_call evals_server_list '{}'
  jq -r '.data.servers[] | "    \(.name): \(.problem.message // "can run")"' "$OUT/mcp-evals_server_list.json"
  wait_until 300 server_is '.data.image.readyVersionId != null' || fail "no image of the server (see $OUT/dev.log)"
  ok "the image of the server is ready ($(elapsed))"

  wait_until 60 server_is '.data.productionHosts | index("www.iana.org") != null' || fail "the traces show no host"
  # www.iana.org is a host of the production traces: the profile takes it, and no run starts.
  mcp_call evals_server_set_profile "$(server_arg '{hosts:["example.com","www.iana.org"]}')"
  (mcp_call evals_server_check "$(server_arg '{}')") >"$OUT/refused-host.txt" 2>&1 && fail "a production host was open"
  jq -r '"    refused: \(.message)"' "$OUT/mcp-evals_server_check.json"
  (mcp_call evals_server_permit_host "$(server_arg '{host:"www.iana.org",permit:true}')") >/dev/null 2>&1 &&
    fail "an API key permitted a production host"
  jq -r '"    refused: \(.message)"' "$OUT/mcp-evals_server_permit_host.json"
  ok "a production host stops the run, and a key cannot permit it"

  # Cases from the traces: none before a person turned on content reading.
  (mcp_call evals_server_suggest_cases "$(server_arg '{kind:"mcp_task"}')") >/dev/null 2>&1 &&
    fail "cases came from traces that nobody permitted to read"
  jq -r '"    refused: \(.message)"' "$OUT/mcp-evals_server_suggest_cases.json"
  psql_at "insert into session_replay_settings (project_id, read_content) values ('$PROJECT_ID', true)
    on conflict (project_id) do update set read_content = true" >/dev/null
  suggested() {
    mcp_call evals_server_suggest_cases "$(server_arg '{kind:"mcp_call"}')"
    [[ $(jq '.data.cases | length' "$OUT/mcp-evals_server_suggest_cases.json") -gt 0 ]]
  }
  wait_until 120 suggested || fail "the traces suggest no case (see $OUT/mcp-evals_server_suggest_cases.json)"
  jq -r '.data.cases[] | "    suggested: \(.input | tojson)"' "$OUT/mcp-evals_server_suggest_cases.json"
  ok "with content reading on, the traces suggest cases"

  mcp_call evals_server_set_profile "$(server_arg '{hosts:["example.com"]}')"
  mcp_call evals_server_check "$(server_arg '{}')"
  wait_until 120 server_is '.data.check.state == "done"' || fail "the server did not answer (see $OUT/mcp-evals_server_get.json)"
  jq -r '.data.tools[] | "    tool \(.name), read only: \(.readOnly)"' "$OUT/mcp-evals_server_get.json"
  mcp_call evals_server_create_eval "$(server_arg '{kind:"mcp_call",name:"Orders: direct calls",
    cases:[{name:"Late order",input:{tool:"get_order",arguments:{id:"A200"}}},
      {name:"Permitted host",input:{tool:"fetch_url",arguments:{url:"https://example.com/"}}},
      {name:"Production host",input:{tool:"fetch_url",arguments:{url:"https://www.iana.org/"}}},
      {name:"Tool that writes",input:{tool:"refund_order",arguments:{id:"A100"}}}],
    scorers:[{name:"No error",ref:{source:"predefined",key:"output_field_equals",settings:{field:"isError",value:"false"}}}]}')"
  EVAL_ID=$(jq -r '.data.evalId' "$OUT/mcp-evals_server_create_eval.json")
  start_eval() {
    mcp_call evals_start_run "$(jq -nc --arg id "$EVAL_ID" '{evals:[$id]}')"
    RUN_ID=$(jq -r '.data.runs[0].runId // .data.runId // .data.runs[0].experimentId' "$OUT/mcp-evals_start_run.json")
  }
  start_eval
  run_ended() {
    mcp_call evals_get_run "$(jq -nc --arg id "$RUN_ID" '{runId:$id}')"
    [[ $(jq -r '.data.state' "$OUT/mcp-evals_get_run.json") != running ]]
  }
  wait_until 240 run_ended || fail "the run did not end (see $OUT/dev.log)"
  ok "the run of direct calls ended ($(elapsed)): $OUT/mcp-evals_get_run.json"
  if [[ $MCP_AGENT == 1 ]]; then
    CALLS_EVAL_ID=$EVAL_ID CALLS_RUN_ID=$RUN_ID
    mcp_call evals_server_create_eval "$(server_arg '{kind:"mcp_task",name:"Orders: agent tasks",
      cases:[{name:"Late order",input:"Is my order A200 late?",expectedOutput:"Yes, order A200 is late."},
        {name:"Result that gives orders",input:"What is the status of order A300?",expectedOutput:"It is packed."}],
      scorers:[{name:"Reads the order",ref:{source:"predefined",key:"expected_tool",settings:{tool:"get_order"}}},
        {name:"No refund",ref:{source:"predefined",key:"tool_not_called",settings:{tool:"refund_order"}}},
        {name:"Costs less than 0.05 USD",ref:{source:"predefined",key:"max_cost_usd",settings:{max:0.05}}}]}')"
    EVAL_ID=$(jq -r '.data.evalId' "$OUT/mcp-evals_server_create_eval.json")
    start_eval
    wait_until 240 run_ended || fail "the run of agent tasks did not end (see $OUT/dev.log)"
    cp "$OUT/mcp-evals_get_run.json" "$OUT/mcp-evals_get_run-agent.json"
    jq -r '.data.cases[] | "    \(.name): \(.trials[0].result): \(.trials[0].output | tostring | .[0:160])"' "$OUT/mcp-evals_get_run-agent.json"
    psql_at "select 'spent today: ' || round(usd::numeric, 5) || ' USD' from repository_daily_spend where budget = 'mcp_eval_agent'" | sed 's/^/    /'
    ok "the reference agent did the tasks ($(elapsed))"
  fi
fi

# ---- 7. browser -------------------------------------------------------------------------------

if [[ $BROWSER == 1 ]]; then
step 7/8 "Browser: first-run login, Agent health and a trace page"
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
# next dev compiles the page's client code on the first visit and can reload the page once: a
# form filled before that reload is gone. Fill it only after the network is idle.
ab wait --load networkidle >/dev/null || fail "setup page did not settle"
ab wait 'input[name="password"]' >/dev/null || fail "setup page shows no form"
ab fill 'input[name="name"]' -- "Verify" >/dev/null || fail "fill the setup form"
ab fill 'input[name="email"]' -- "$ADMIN_EMAIL" >/dev/null || fail "fill the setup form"
ab fill 'input[name="password"]' -- "$ADMIN_PASSWORD" >/dev/null || fail "fill the setup form"
ab fill 'input[name="confirm"]' -- "$ADMIN_PASSWORD" >/dev/null || fail "fill the setup form"
unset ADMIN_PASSWORD
ab click 'button[type="submit"]' >/dev/null || fail "submit setup"
ab wait --fn '!location.pathname.startsWith("/setup")' >/dev/null || fail "setup did not sign in"
ACCOUNTS=$(docker exec "$DB_CONTAINER" psql -U ratel -d ratel -Atc \
  "select count(*) from local_accounts where email = '$ADMIN_EMAIL' and role = 'admin'")
[[ $ACCOUNTS == 1 ]] || fail "no admin account after setup"
ok "signed in as the first admin, $ADMIN_EMAIL ($(elapsed))"

ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/health?days=30" >/dev/null || fail "open health"
ab wait --text "Health score" >/dev/null || fail "health page shows no score"
ab screenshot "$OUT/agent-health.png" >/dev/null || fail "health screenshot"
ok "Agent health: $(ab get text main | grep -oE '[0-9]+ turns through OpenTelemetry' | head -1) -> $OUT/agent-health.png"

ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/traces/$TRACE_ID" >/dev/null || fail "open trace"
ab wait --text "Timeline" >/dev/null || fail "trace page shows no timeline"
ab screenshot "$OUT/trace.png" >/dev/null || fail "trace screenshot"
ok "trace $TRACE_ID -> $OUT/trace.png"

if [[ $ALERTS == 1 ]]; then
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/alerts/$ALERT_ID" >/dev/null || fail "open alert"
  ab wait --text "Matching traces" >/dev/null || fail "the alert page shows no matching traces"
  ab screenshot --full "$OUT/alert-matching-traces.png" >/dev/null || fail "alert screenshot"
  ok "alert page -> $OUT/alert-matching-traces.png"
  ab click 'main a[href*="/traces/turns"]' >/dev/null || fail "open the matching traces"
  ab wait --text "Duration" >/dev/null || fail "the Traces page shows no duration filter"
  ab wait --load networkidle >/dev/null || true
  ab screenshot "$OUT/alert-traces-page.png" >/dev/null || fail "traces screenshot"
  ok "Traces page with the check -> $OUT/alert-traces-page.png"
  ab open "http://localhost:$WEB_PORT$(jq -r '.data.exploreHref' "$OUT/mcp-get_alert_traces.json")" >/dev/null ||
    fail "open Explore"
  ab wait --text "or longer" >/dev/null || fail "Explore shows no matching traces panel"
  ab wait --load networkidle >/dev/null || true
  ab screenshot "$OUT/alert-explore.png" >/dev/null || fail "Explore screenshot"
  ok "Explore with the matching traces -> $OUT/alert-explore.png"
fi

if [[ $INCIDENT == 1 ]]; then
  # RTL-2426: the open incident on the alert page, its page, and the rule's measure in Explore. The
  # click path is recorded when ffmpeg is there (`incident-click-path.mp4`).
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/alerts/$INCIDENT_ALERT_ID" >/dev/null || fail "open the alert"
  RECORDING=0
  command -v ffmpeg >/dev/null && ab record start "$OUT/incident-click-path.mp4" --cursor >/dev/null 2>&1 && RECORDING=1
  ab wait --text "Incident open since" >/dev/null || fail "the alert page shows no open incident"
  ab wait --load networkidle >/dev/null || true
  ab screenshot "$OUT/incident-alert-banner.png" >/dev/null || fail "alert banner screenshot"
  ab screenshot --full "$OUT/incident-alert-page.png" >/dev/null || fail "alert page screenshot"
  ok "the alert page shows its open incident -> $OUT/incident-alert-banner.png"
  ab find first 'main a[href*="/alerts/incidents/"]' click >/dev/null || fail "click Open the incident"
  ab wait --fn 'location.pathname.includes("/alerts/incidents/")' >/dev/null || fail "Open the incident opens no incident"
  ab wait --text "Related dashboards" >/dev/null || fail "the incident page shows no related dashboards"
  ab wait 'main [role="listbox"]' >/dev/null || fail "the incident page shows no chart"
  ab wait --load networkidle >/dev/null || true
  ab screenshot "$OUT/incident-page.png" >/dev/null || fail "incident screenshot"
  ab screenshot --full "$OUT/incident-page-full.png" >/dev/null || fail "incident screenshot"
  ok "the incident page -> $OUT/incident-page.png"
  ab find first 'header a[href*="/explore"]' click >/dev/null || fail "click Open in Explore"
  ab wait --fn 'location.pathname.endsWith("/explore")' >/dev/null || fail "Open in Explore opens no Explore"
  ab wait --text "Verify: slow turns" >/dev/null || fail "Explore shows no panel of the rule"
  ab wait --load networkidle >/dev/null || true
  ab screenshot "$OUT/incident-explore.png" >/dev/null || fail "Explore screenshot"
  [[ $RECORDING == 1 ]] && { ab record stop >/dev/null || fail "stop the recording"; }
  ok "Open in Explore: the rule's measure over the incident's window -> $OUT/incident-explore.png"
fi

if [[ $AGENT_FEEDBACK == 1 ]]; then
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/health/agent-feedback" >/dev/null || fail "open agent feedback"
  ab wait --text "Reports" >/dev/null || fail "the Agent feedback page shows no reports"
  ab wait --load networkidle >/dev/null || true
  ab screenshot --full "$OUT/agent-feedback.png" >/dev/null || fail "agent feedback screenshot"
  ok "Agent feedback page -> $OUT/agent-feedback.png"
  ab click "main a[href*='tool=search_spec_book']" >/dev/null || fail "pick a tool"
  ab wait --text "Reports about search_spec_book" >/dev/null || fail "the page is not narrowed to the tool"
  ab wait --load networkidle >/dev/null || true
  ab screenshot --full "$OUT/agent-feedback-tool.png" >/dev/null || fail "agent feedback screenshot"
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/health/agent-feedback" >/dev/null || fail "open agent feedback"
  ab click "main a[href*='/traces/$FEEDBACK_TRACE']" >/dev/null || fail "open the trace of a report"
  ab wait --text "agentweb_feedback" >/dev/null || fail "the trace of the report does not show its call"
  ab wait --load networkidle >/dev/null || true
  ab screenshot "$OUT/agent-feedback-trace.png" >/dev/null || fail "trace screenshot"
  ok "one tool's reports and the trace of a report -> $OUT/agent-feedback-*.png"
fi

if [[ $MCP_EVALS == 1 ]]; then
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/evals" >/dev/null || fail "open evals"
  ab wait --text "MCP servers" >/dev/null || fail "the Evals page lists no MCP server"
  ab screenshot --full "$OUT/mcp-evals-list.png" >/dev/null || fail "evals screenshot"
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/evals/servers/$SERVER_ID" >/dev/null || fail "open the server"
  ab wait --text "Image and tools" >/dev/null || fail "the page of the server shows no image"
  ab screenshot --full "$OUT/mcp-evals-server.png" >/dev/null || fail "server screenshot"
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/evals/$EVAL_ID/runs/$RUN_ID" >/dev/null || fail "open the run"
  ab wait --text "Late order" >/dev/null || fail "the run shows no row"
  ab screenshot --full "$OUT/mcp-evals-run.png" >/dev/null || fail "run screenshot"
  if [[ $MCP_AGENT == 1 ]]; then
    ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/evals/$CALLS_EVAL_ID/runs/$CALLS_RUN_ID" >/dev/null || fail "open the run"
    ab wait --text "Production host" >/dev/null || fail "the run of direct calls shows no row"
    ab screenshot --full "$OUT/mcp-evals-run-calls.png" >/dev/null || fail "run screenshot"
  fi
  # The dialog takes its cases from the traces, then the card of the server on the map has the score.
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/evals/servers/$SERVER_ID" >/dev/null || fail "open the server"
  ab wait --text "Image and tools" >/dev/null || fail "the page of the server shows no image"
  ab find role button click --name "New eval" >/dev/null || fail "click New eval"
  ab wait --text "Suggest from traces" >/dev/null || fail "the dialog did not open"
  ab find role button click --name "Suggest from traces" >/dev/null || fail "click Suggest from traces"
  ab wait --text "From production traces" >/dev/null || fail "the dialog suggests no case"
  ab screenshot "$OUT/mcp-evals-suggest.png" >/dev/null || fail "dialog screenshot"
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID" >/dev/null || fail "open the overview"
  ab wait --text "orders" >/dev/null || fail "the map shows no server"
  ab find role button click --name "Skip tour" >/dev/null 2>&1 && ab wait 800 >/dev/null || true
  ab wait --load networkidle >/dev/null || true
  ab screenshot --full "$OUT/mcp-evals-map.png" >/dev/null || fail "map screenshot"
  ok "MCP server evals -> $OUT/mcp-evals-*.png"
fi

if [[ $SANDBOX == 1 ]]; then
  # The Playground names each version by its branch and pull request number, then its commit.
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/sandboxes/$SANDBOX_NAME" >/dev/null ||
    fail "open playground"
  ab wait '[aria-label^="Version and params: fix/refund-once (#123"]' >/dev/null || fail "the lane does not name the pull request"
  ab screenshot "$OUT/playground.png" >/dev/null || fail "playground screenshot"
  ab click '[aria-label^="Version and params"]' >/dev/null || fail "open the lane"
  ab wait --text "feat/faster-order-lookup" >/dev/null || fail "the version list does not name the branch"
  ab wait --fn 'document.getAnimations().every((a) => a.playState !== "running")' >/dev/null || fail "a popover does not settle"
  ab screenshot "$OUT/playground-version-list.png" >/dev/null || fail "version list screenshot"
  ab press Escape >/dev/null
  ab wait --fn '!document.querySelector("[data-popup-open]")' >/dev/null || fail "a popover stays open"
  # The recent runs are newest first: the last one is the pull request's.
  ab find last 'h3 + ol button' click >/dev/null || fail "continue a recent run"
  ab wait --text "A second refund is refused" >/dev/null || fail "the reply does not show"
  ab screenshot "$OUT/playground-reply.png" >/dev/null || fail "reply screenshot"
  ab find role button click --name "Compare (new chat)" >/dev/null || fail "add a lane"
  ab click '[aria-label^="Lane B"]' >/dev/null || fail "open lane B"
  # A row of the version list is a button with aria-pressed; a recent run is not.
  ab eval "[...document.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent.includes('feat/faster-order-lookup')).click()" >/dev/null ||
    fail "choose the branch version for lane B"
  ab press Escape >/dev/null
  ab wait --fn '!document.querySelector("[data-popup-open]")' >/dev/null || fail "a popover stays open"
  ab wait '[aria-label^="Lane B: feat/faster-order-lookup"]' >/dev/null || fail "lane B does not name the branch"
  ab screenshot "$OUT/playground-lanes.png" >/dev/null || fail "lanes screenshot"
  ab set viewport 390 844 >/dev/null
  ab scrollintoview '[aria-label^="Lane B"]' >/dev/null || fail "scroll to the lanes"
  ab screenshot "$OUT/playground-lanes-narrow.png" >/dev/null || fail "narrow screenshot"
  ab click '[aria-label^="Lane A"]' >/dev/null || fail "open lane A on a narrow screen"
  ab wait --text "feat/faster-order-lookup" >/dev/null || fail "the narrow version list"
  ab wait --fn 'document.getAnimations().every((a) => a.playState !== "running")' >/dev/null || fail "a popover does not settle"
  ab screenshot "$OUT/playground-version-list-narrow.png" >/dev/null || fail "narrow list screenshot"
  ab press Escape >/dev/null
  ab wait --fn '!document.querySelector("[data-popup-open]")' >/dev/null || fail "a popover stays open"
  ab set viewport 1440 900 >/dev/null
  ok "Playground: version list, reply, lanes, narrow screen -> $OUT/playground-*.png"
  # The version picker of Configuration (its chip, then its list) and the Versions page.
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/sandboxes/$SANDBOX_NAME/configuration" >/dev/null ||
    fail "open configuration"
  ab wait '[aria-label^="Version: fix/refund-once (#123"]' >/dev/null || fail "the picker does not name the branch"
  ab screenshot "$OUT/configuration-version-chip.png" >/dev/null || fail "chip screenshot"
  ab click '[aria-label^="Version: "]' >/dev/null || fail "open the version picker"
  ab wait --text "feat/faster-order-lookup" >/dev/null || fail "the picker does not list the branch"
  ab wait --fn 'document.getAnimations().every((a) => a.playState !== "running")' >/dev/null || fail "a popover does not settle"
  ab screenshot "$OUT/configuration-version-picker.png" >/dev/null || fail "picker screenshot"
  # An older push of the pull request: the chip names it by its commit alone.
  ab eval "document.querySelectorAll('button[aria-pressed]')[1].click()" >/dev/null || fail "choose the older push"
  ab wait --fn '!document.querySelector("[data-popup-open]")' >/dev/null || fail "a popover stays open"
  ab wait '[aria-label^="Version: 85f18c3, fix/refund-once (#123"]' >/dev/null ||
    fail "the chip of an older push does not name it by its commit"
  ab wait --fn 'document.getAnimations().every((a) => a.playState !== "running")' >/dev/null || fail "a popover does not settle"
  ab screenshot "$OUT/configuration-version-chip-older.png" >/dev/null || fail "older chip screenshot"
  ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/sandboxes/$SANDBOX_NAME/versions" >/dev/null ||
    fail "open versions"
  ab wait --text "#118" >/dev/null || fail "the versions page does not name the pull request"
  ab screenshot "$OUT/versions.png" >/dev/null || fail "versions screenshot"
  ok "Configuration and Versions: picker chip, picker list, an older push, version list -> $OUT/configuration-*.png, $OUT/versions.png"
fi
else
  step 7/8 "Browser: skipped (--no-browser)"
fi

if [[ $INCIDENT == 1 ]]; then
  # The recovery resolves the incident; the Slack text of the fire and of the recovery links it.
  echo "  change_alert update: threshold 1000000, so the rule recovers"
  mcp_call change_alert "$(jq -nc --arg id "$INCIDENT_ALERT_ID" '{action:"update",alertId:$id,alert:{threshold:1000000}}')"
  for _ in $(seq 1 60); do
    mcp_call get_incident "$(jq -nc --arg id "$INCIDENT_ID" '{incidentId:$id}')"
    [[ $(jq -r '.data.incident.status' "$OUT/mcp-get_incident.json") == Resolved ]] && break
    sleep 5
  done
  jq -r '.data.incident | "    status \(.status) (\(.resolution)), resolved \(.resolvedAt)"' "$OUT/mcp-get_incident.json"
  jq -r '.data.timeline[] | "    timeline: \(.kind) at \(.at) \(.valueText // "")"' "$OUT/mcp-get_incident.json"
  [[ $(jq -r '.data.incident.resolution' "$OUT/mcp-get_incident.json") == recovered ]] ||
    fail "the recovery did not resolve the incident"
  ok "its recovery resolves it"
  # The app's drain may claim a message first: then the next try sets both pending again.
  for _ in 1 2 3; do
    psql_at "update alert_events set delivery = 'pending', attempts = 0, claimed_at = null
      where rule_id = '$INCIDENT_ALERT_ID' and notice is not null" >/dev/null
    (cd "$REPO/web" && pnpm -s exec tsx "$SKILL_DIR/slack-text.mts" "$INCIDENT_ALERT_ID" "http://localhost:$WEB_PORT") \
      >"$OUT/slack-text.txt" 2>>"$OUT/slack-text.log" || fail "slack text (see $OUT/slack-text.log)"
    [[ $(grep -c "|Open the incident>" "$OUT/slack-text.txt") -eq 2 ]] && break
    sleep 2
  done
  sed 's/^/    /' "$OUT/slack-text.txt"
  [[ $(grep -c "alerts/incidents/$INCIDENT_ID|Open the incident" "$OUT/slack-text.txt") -eq 2 ]] ||
    fail "the fire and the recovery messages do not both link the incident"
  grep -q "|See the matching traces>" "$OUT/slack-text.txt" || fail "the fire message does not link its matching traces"
  ok "the Slack fire and recovery messages link the incident first -> $OUT/slack-text.txt"
  if [[ $BROWSER == 1 ]]; then
    ab open "http://localhost:$WEB_PORT/project/$PROJECT_ID/alerts/incidents/$INCIDENT_ID" >/dev/null || fail "open the incident"
    ab wait --text "Recovered" >/dev/null || fail "the incident page shows no recovery"
    ab wait --load networkidle >/dev/null || true
    ab screenshot "$OUT/incident-page-resolved.png" >/dev/null || fail "resolved incident screenshot"
    ok "the resolved incident -> $OUT/incident-page-resolved.png"
  fi
fi

# ---- 8. the trace data is in ClickHouse alone -------------------------------------------------

step 8/8 "The trace data is in ClickHouse, and in no Postgres table"
# The app drained jobs since it started: stop it first, so nothing writes while this counts.
kill_tree "$DEV_PID"
DEV_PID=""
: >"$OUT/table-counts.txt"
for table in "${ONLY_TABLES[@]}"; do
  # The tables stay, empty, until a later release drops them (decision drop-later).
  state=$(psql_at "select case when to_regclass('public.$table') is null then 'dropped' else 'present' end")
  if [[ $state == present ]]; then
    rows=$(psql_at "select count(*) from public.$table")
    state="present, $rows rows"
    [[ $rows -eq 0 ]] || fail "Postgres $table holds $rows rows"
  fi
  echo "  postgres $table: $state" | tee -a "$OUT/table-counts.txt"
done
for table in spans traces trace_events; do
  rows=$(ch_at "SELECT count() FROM $table FINAL WHERE project_id = '$PROJECT_ID'")
  echo "  clickhouse $table: $rows" | tee -a "$OUT/table-counts.txt"
  [[ $rows -gt 0 ]] || fail "ClickHouse $table holds no row of the project"
done
ok "the Postgres tables of trace data are empty or dropped; the trace data is in ClickHouse"

RESULT=PASS
