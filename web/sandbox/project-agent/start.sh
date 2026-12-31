#!/bin/bash
# Starts the databases on the clock of the seeded data, then the entry of the eval. An argument goes to the
# entry: `check-harness` checks the cases with no network, and exits.
set -euo pipefail
EVAL_NOW=$(cat /data/now)
. /app/web/scripts/mcp-eval-image/databases.sh
start_databases
export ANTHROPIC_API_KEY="${ANTHROPIC_API_KEY:-none}"
# ClickHouse counts the memory of the whole container in its limit of 1.2 GB. With no cap, the garbage of the many
# runs of `check-harness` leaves no memory for its queries.
exec node --max-old-space-size=400 eval.mjs "$@"
