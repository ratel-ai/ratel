#!/bin/bash
# Starts the databases on the clock of the seeded data, then the app. The MCP server answers on $PORT at
# /api/mcp. EVAL_NOW in the environment sets another time.
set -euo pipefail
if [[ ! ${EVAL_API_KEY:-} =~ ^rtl_[A-Za-z0-9_-]{32,}$ ]]; then
  echo "Set the secret EVAL_API_KEY to a test value, and choose it as the token of the server. The value starts with rtl_ and has 32 or more letters or digits after that." >&2
  exit 1
fi
EVAL_NOW=${EVAL_NOW:-$(cat /data/now)}
. "$(dirname "$0")/databases.sh"
start_databases
# The app stores the hash of this key in the seeded project at its start.
export RATEL_BOOTSTRAP_API_KEY="$EVAL_API_KEY"
unset EVAL_API_KEY
# No jobs, no telemetry, and the public default secrets: the container holds test data only.
export APP_ROLE=api NODE_ENV=production HOSTNAME=0.0.0.0 RATEL_INSECURE_DEFAULTS=1
export BASE_URL="http://localhost:${PORT:=3000}" PORT
exec node /app/standalone/web/server.js
