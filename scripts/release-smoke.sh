#!/usr/bin/env bash
# The release smoke test (RELEASING.md, "Smoke test"): a fresh install of one built image, used
# with no browser, and checked before any version or latest tag points at it.
#
#   scripts/release-smoke.sh <image>      for example docker.io/ratelai/ratel@sha256:… or ratel-web
#
# In a new folder it starts this checkout's docker-compose.yml on that image, with an .env made
# from this checkout's .env.example as the installer makes it (new secrets, the headless admin),
# plus RATEL_BOOTSTRAP_API_KEY. Then it:
#   1. checks the boot made the first admin and stored the key,
#   2. sends one trace to POST /v1/traces and expects 202,
#   3. reads it back with the MCP tool get_trace,
#   4. calls MCP tools/list,
#   5. fails on any "level":50 line in the web or worker log during the first SMOKE_WINDOW
#      seconds (120) after the start.
# It uses a compose project of its own (SMOKE_PROJECT, default ratel-smoke) and deletes it, with
# its volume, at the end. SMOKE_PORT and SMOKE_DB_PORT (3000, 5432) move its ports, SMOKE_KEEP=1
# keeps it running, and SMOKE_OUT (default: the new folder) gets web.log and worker.log.
set -euo pipefail

IMAGE_REF="${1:?usage: scripts/release-smoke.sh <image>}"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PROJECT="${SMOKE_PROJECT:-ratel-smoke}"
PORT="${SMOKE_PORT:-3000}"
DB_PORT="${SMOKE_DB_PORT:-5432}"
WINDOW="${SMOKE_WINDOW:-120}"
BASE="http://127.0.0.1:$PORT"
WORK=$(mktemp -d)
OUT="${SMOKE_OUT:-$WORK}"
LOCAL_TAG="smoke-$$"

say() { printf '==> %s\n' "$*"; }
fail() {
  printf '::error::release smoke: %s\n' "$*" >&2
  exit 1
}

dc() { docker compose --project-name "$PROJECT" --project-directory "$WORK" "$@"; }

save_logs() {
  mkdir -p "$OUT"
  dc logs --no-color --no-log-prefix web >"$OUT/web.log" 2>&1 || true
  dc logs --no-color --no-log-prefix worker >"$OUT/worker.log" 2>&1 || true
}

cleanup() {
  code=$?
  save_logs
  if [ "$code" -ne 0 ]; then
    say "Failed. The last lines of each log ($OUT):"
    tail -n 60 "$OUT/web.log" "$OUT/worker.log" || true
  fi
  if [ "${SMOKE_KEEP:-0}" != 1 ]; then
    dc down --volumes --remove-orphans >/dev/null 2>&1 || true
    docker image rm "ratelai/ratel:$LOCAL_TAG" >/dev/null 2>&1 || true
    # The generated .env holds this run's secrets; the logs in $OUT stay for the upload.
    rm -f "$WORK/.env"
  fi
  exit "$code"
}
trap cleanup EXIT

random_hex() { openssl rand -hex 32; }

# An env line replaced or added, as install.sh's set_env_line does.
set_env() {
  grep -v "^$1=" "$WORK/.env" >"$WORK/.env.next" || true
  printf '%s=%s\n' "$1" "$2" >>"$WORK/.env.next"
  mv "$WORK/.env.next" "$WORK/.env"
}

say "Image $IMAGE_REF"
# Compose runs ratelai/ratel:$RATEL_VERSION, so the image under test gets a local tag of that name
# and compose never pulls it.
if ! docker image inspect "$IMAGE_REF" >/dev/null 2>&1; then
  docker pull --quiet "$IMAGE_REF" >/dev/null
fi
docker tag "$IMAGE_REF" "ratelai/ratel:$LOCAL_TAG"

say "A fresh install in $WORK"
cp "$ROOT/docker-compose.yml" "$WORK/"
(umask 077 && cp "$ROOT/.env.example" "$WORK/.env")
admin_email=smoke@example.com
admin_password=$(random_hex)
api_key="rtl_$(openssl rand -hex 24)"
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "::add-mask::$admin_password"
  echo "::add-mask::$api_key"
fi
for name in POSTGRES_PASSWORD TRACE_SIGNALS_HASH_SALT RATEL_SECRET_KEY CRON_SECRET CLICKHOUSE_PASSWORD CLICKHOUSE_RQL_PASSWORD; do
  set_env "$name" "$(random_hex)"
done
set_env SANDBOX_SECRETS_KEY "$(openssl rand -base64 32)"
set_env RATEL_ADMIN_EMAIL "$admin_email"
set_env RATEL_ADMIN_PASSWORD "$admin_password"
set_env RATEL_BOOTSTRAP_API_KEY "$api_key"
set_env RATEL_VERSION "$LOCAL_TAG"
set_env RATEL_PORT "$PORT"
set_env RATEL_DB_PORT "$DB_PORT"
set_env BASE_URL "$BASE"
# Compose takes a variable from the calling shell over the same one in .env: a shell that exports
# RATEL_VERSION would start another image. Only the .env written here may decide.
while IFS='=' read -r name _; do
  if [[ "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then unset "$name"; fi
done <"$WORK/.env"
unset COMPOSE_FILE COMPOSE_PROFILES COMPOSE_ENV_FILES COMPOSE_PATH_SEPARATOR
images=$(dc config --images)
grep --quiet --line-regexp --fixed-strings "ratelai/ratel:$LOCAL_TAG" <<<"$images" ||
  fail "compose would not run the image under test: $images"

say "Start"
started=$(date +%s)
# --pull missing: Postgres comes from Docker Hub on a clean runner, and the image under test is
# already here under its local tag, so compose never fetches another one.
dc up --detach --wait --wait-timeout 240 --pull missing || fail "docker compose up did not get healthy"
curl --fail --silent --show-error "$BASE/api/health" >/dev/null || fail "/api/health did not answer 200"

say "1. The admin and the key, with no browser"
web_log=$(dc logs --no-color --no-log-prefix web)
grep --quiet 'Login: made the first admin' <<<"$web_log" || fail "the boot did not make the first admin"
grep --quiet 'API key: stored RATEL_BOOTSTRAP_API_KEY' <<<"$web_log" || fail "the boot did not store RATEL_BOOTSTRAP_API_KEY"
if grep --quiet --fixed-strings "${api_key#rtl_}" <<<"$web_log"; then fail "the web log holds the API key"; fi

say "2. POST /v1/traces"
trace_id=$(openssl rand -hex 16)
now="$(date +%s)000000000"
code=$(curl --silent --show-error --output "$WORK/trace.out" --write-out '%{http_code}' \
  -X POST "$BASE/v1/traces" \
  -H "Authorization: Bearer $api_key" -H "Content-Type: application/json" \
  -d '{ "resourceSpans": [{
        "resource": { "attributes": [
          { "key": "service.name", "value": { "stringValue": "release-smoke" } } ] },
        "scopeSpans": [{ "spans": [{
          "traceId": "'"$trace_id"'", "spanId": "0123456789abcdef", "name": "release-smoke-chat",
          "kind": 3, "startTimeUnixNano": "'"$now"'", "endTimeUnixNano": "'"$now"'",
          "attributes": [
            { "key": "gen_ai.operation.name", "value": { "stringValue": "chat" } },
            { "key": "gen_ai.request.model", "value": { "stringValue": "smoke-model" } },
            { "key": "gen_ai.usage.input_tokens", "value": { "intValue": "12" } },
            { "key": "gen_ai.usage.output_tokens", "value": { "intValue": "3" } } ] }] }] }] }')
[ "$code" = 202 ] || fail "POST /v1/traces answered $code, not 202: $(head -c 400 "$WORK/trace.out")"

# One JSON-RPC call to /api/mcp; prints the response's JSON (a plain body or the SSE data line).
mcp() {
  curl --silent --show-error --fail-with-body -X POST "$BASE/api/mcp" \
    -H "Authorization: Bearer $api_key" -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}" |
    python3 -c '
import json, sys
raw = sys.stdin.read()
data = [l[5:].strip() for l in raw.splitlines() if l.startswith("data:")]
print(json.dumps(json.loads(data[-1] if data else raw)))'
}

say "3. Read the trace back (MCP get_trace)"
found=""
for _ in $(seq 15); do
  if reply=$(mcp tools/call "{\"name\":\"get_trace\",\"arguments\":{\"traceId\":\"$trace_id\"}}" 2>&1) &&
    python3 -c '
import json, sys
r = json.loads(sys.argv[1]).get("result") or {}
text = "".join(c.get("text", "") for c in r.get("content", []))
sys.exit(0 if not r.get("isError") and "release-smoke-chat" in text else 1)' "$reply"; then
    found=1
    break
  fi
  sleep 2
done
[ -n "$found" ] || fail "get_trace did not return the trace: ${reply:0:400}"

say "4. MCP tools/list"
tools=$(mcp tools/list '{}' | python3 -c '
import json, sys
r = json.load(sys.stdin)
if "error" in r: sys.exit("tools/list failed: " + json.dumps(r["error"]))
print(len(r["result"]["tools"]))') || fail "MCP tools/list failed"
[ "$tools" -gt 0 ] || fail "MCP tools/list listed no tool"
say "   $tools tools"

say "5. No error or fatal log line (level 50 or 60) in the first ${WINDOW}s"
left=$((started + WINDOW - $(date +%s)))
if [ "$left" -gt 0 ]; then sleep "$left"; fi
save_logs
# Read whole before matching: grep -q stops early and would end a pipe under pipefail.
for service in web worker; do
  errors=$(grep -cE '"level":(50|60)' "$OUT/$service.log" || true)
  if [ "$errors" -gt 0 ]; then
    grep -E '"level":(50|60)' "$OUT/$service.log" | head -n 5 >&2
    fail "the $service log has $errors error or fatal line(s)"
  fi
done
state=$(dc ps --all --format '{{.Service}} {{.State}}')
if grep -v ' running$' <<<"$state" | grep --quiet .; then fail "a container stopped: $state"; fi

say "Passed: admin and key made headless, trace 202 and read back, $tools MCP tools, no error or fatal line."
