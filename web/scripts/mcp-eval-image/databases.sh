# shellcheck shell=bash
# The two databases of the image `evals`, on the loopback of the container. Sourced by `seed.sh` and
# `serve.sh`. The passwords are public: the databases hold synthetic data, and nothing outside the
# container reaches them.
export DATABASE_URL=postgres://ratel:ratel@127.0.0.1:5432/ratel DATABASE_SSL=disable
export CLICKHOUSE_URL=http://127.0.0.1:8123 CLICKHOUSE_USER=ratel CLICKHOUSE_PASSWORD=ratel
export CLICKHOUSE_RQL_PASSWORD=ratel_rql
export RATEL_COMPOSITION=oss LOG_LEVEL=warn

PG_BIN=$(echo /usr/lib/postgresql/*/bin)

# EVAL_NOW (an ISO time, optional): Node and Postgres start at this time and go on from there, so "today"
# has the same data on each day. ClickHouse keeps the real time: each query gets its window from Node.
POSTGRES_CLOCK=()
if [[ -n ${EVAL_NOW:-} ]]; then
  EVAL_CLOCK_OFFSET_S=$(($(date -d "$EVAL_NOW" +%s) - $(date +%s)))
  export EVAL_CLOCK_OFFSET_S NODE_OPTIONS="--import=/app/web/scripts/mcp-eval-image/clock.mjs"
  POSTGRES_CLOCK=(env "LD_PRELOAD=$(echo /usr/lib/*/faketime/libfaketime.so.1)" "FAKETIME=$(printf '%+d' "$EVAL_CLOCK_OFFSET_S")" FAKETIME_DONT_FAKE_MONOTONIC=1)
fi

# The time now on the clock of the image.
eval_now() { date -u -d "@$(($(date +%s) + ${EVAL_CLOCK_OFFSET_S:-0}))" +%Y-%m-%dT%H:%M:%SZ; }

# start_databases [bytes]: the memory limit of the ClickHouse server, 0 for none.
start_databases() {
  "${POSTGRES_CLOCK[@]}" "$PG_BIN/pg_ctl" -D /data/postgres -o "-c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp" -w -t 60 -l /tmp/postgres.log start >/dev/null || {
    tail -n 20 /tmp/postgres.log >&2
    return 1
  }
  CLICKHOUSE_MEMORY_LIMIT=${1:-1200000000} clickhouse server --config-file=/app/web/scripts/mcp-eval-image/clickhouse.xml >/tmp/clickhouse.log 2>&1 &
  CLICKHOUSE_PID=$!
  for _ in $(seq 1 240); do
    clickhouse client --user ratel --password ratel --query "SELECT 1" >/dev/null 2>&1 && return 0
    kill -0 "$CLICKHOUSE_PID" 2>/dev/null || break
    sleep 0.25
  done
  tail -n 20 /tmp/clickhouse.log >&2
  echo "ClickHouse did not start." >&2
  return 1
}

stop_databases() {
  kill "$CLICKHOUSE_PID"
  wait "$CLICKHOUSE_PID" || true
  "$PG_BIN/pg_ctl" -D /data/postgres -w stop >/dev/null
}
