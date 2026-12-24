#!/bin/bash
# The build step of the image `evals`: makes both databases, migrates them and seeds the synthetic
# project Site Copilot, so that each container of an eval starts with the same data.
# The times of the data count back from the build: build the image again when a case needs recent data.
set -euo pipefail
. "$(dirname "$0")/databases.sh"
"$PG_BIN/initdb" -D /data/postgres -U ratel --auth=trust --encoding=UTF8 --locale=C.UTF-8 --no-sync >/dev/null
# A build has no limit of 2 GB, and the seed needs more memory than a run.
start_databases --max_server_memory_usage=0
"$PG_BIN/createdb" -h 127.0.0.1 -U ratel ratel
pnpm -s migrate
# The idle close of 1 s closes the turns of the seed, so the readings have finished turns.
TRACE_TURNS_IDLE_CLOSE_MS=1000 pnpm -s seed --turns 80 --drain 6
# The test key goes to the oldest project that is not a demo.
"$PG_BIN/psql" -h 127.0.0.1 -U ratel -d ratel -qc "update projects set is_demo = false"
stop_databases
