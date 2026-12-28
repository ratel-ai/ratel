# shellcheck shell=bash
# The two databases of the image `evals`, on the loopback of the container. Sourced by `seed.sh` and
# `serve.sh`. The passwords are public: the databases hold synthetic data, and nothing outside the
# container reaches them.
export DATABASE_URL=postgres://ratel:ratel@127.0.0.1:5432/ratel DATABASE_SSL=disable
export CLICKHOUSE_URL=http://127.0.0.1:8123 CLICKHOUSE_USER=ratel CLICKHOUSE_PASSWORD=ratel
export CLICKHOUSE_RQL_PASSWORD=ratel_rql
export RATEL_COMPOSITION=oss LOG_LEVEL=warn

PG_BIN=$(echo /usr/lib/postgresql/*/bin)

# start_databases [server settings]: more settings of the ClickHouse server, such as --name=value.
start_databases() {
  "$PG_BIN/pg_ctl" -D /data/postgres -o "-c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp" -w -t 60 -l /tmp/postgres.log start >/dev/null || {
    tail -n 20 /tmp/postgres.log >&2
    return 1
  }
  clickhouse server --config-file=/app/web/scripts/mcp-eval-image/clickhouse.xml -- "$@" >/tmp/clickhouse.log 2>&1 &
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
