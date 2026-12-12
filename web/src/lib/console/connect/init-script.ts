import { buildTestTraceBody } from "@/lib/console/onboarding/test-trace";

/**
 * GET /init.sh: `ratel connect` for a machine without Node. POSIX sh and curl only.
 *
 *   curl -fsSL <origin>/init.sh | sh -s -- RC-XXXXXXXX
 *
 * It claims the code, writes the key to `.env` (and `.env` to `.gitignore` when nothing ignores
 * it), sends one test span with the key, and prints the trace's link. The key is never printed:
 * it goes to curl through its config on stdin (not argv, which `ps` shows), and every message is
 * written without it. `.env` is checked for writing before the code is spent.
 */

const SERVICE_NAME = "ratel-connect";
/** Placeholders the script fills in: they are not valid in a span, so a missed one fails loudly. */
const SENTINEL = {
  traceId: "__TRACE_ID__",
  spanId: "__SPAN_ID__",
  start: "__START_NS__",
  end: "__END_NS__",
};

/** The test span of `test-trace.ts` as one JSON line with placeholders, for sed to fill. */
export function testTraceTemplate(): string {
  const now = new Date(Date.UTC(2000, 0, 1, 0, 0, 10));
  const body = JSON.stringify(
    buildTestTraceBody({
      serviceName: SERVICE_NAME,
      now,
      ids: { traceId: SENTINEL.traceId, spanId: SENTINEL.spanId },
    }),
  );
  const ns = (at: number) => `${BigInt(at) * BigInt(1_000_000)}`;
  return body
    .replace(`"${ns(now.getTime() - 1_200)}"`, `"${SENTINEL.start}"`)
    .replace(`"${ns(now.getTime())}"`, `"${SENTINEL.end}"`)
    .replace(`"scope":{"name":"ratel-console"}`, `"scope":{"name":"${SERVICE_NAME}"}`);
}

/** Single-quoted for sh: a quote inside closes, escapes and reopens. */
function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function renderInitScript(origin: string): string {
  const base = origin.replace(/\/+$/, "");
  return `#!/bin/sh
# ratel connect: claims a connect code from the Ratel console, writes this project's ingest key
# to .env, sends a test trace and prints its link. The key is written to .env only.
#
#   curl -fsSL ${base}/init.sh | sh -s -- RC-XXXXXXXX
set -eu
umask 077

RATEL_ORIGIN=${shQuote(base)}
ENV_FILE=.env
TRACE_TEMPLATE=${shQuote(testTraceTemplate())}

fail() {
  printf 'ratel: %s\\n' "$1" >&2
  exit 1
}

code=$(printf '%s' "\${1:-}" | tr 'a-z' 'A-Z' | tr -d ' \\t\\r\\n')
[ -n "$code" ] ||
  fail "usage: curl -fsSL $RATEL_ORIGIN/init.sh | sh -s -- RC-XXXXXXXX (create a code in the Ratel console)"
printf '%s' "$code" | grep -Eq '^RC-?[0-9A-Z]{8}$' ||
  fail "$code is not a connect code. It looks like RC-XXXXXXXX."
command -v curl >/dev/null 2>&1 || fail "curl is required."

# Spend the code only once the key has somewhere to go.
if [ -e "$ENV_FILE" ]; then
  [ -f "$ENV_FILE" ] && [ -w "$ENV_FILE" ] || fail "cannot write $ENV_FILE in $(pwd). Nothing was claimed."
else
  [ -w . ] || fail "cannot create $ENV_FILE in $(pwd). Nothing was claimed."
fi

tmp=$(mktemp "\${TMPDIR:-/tmp}/ratel-connect.XXXXXX") || fail "cannot create a temporary file."
cleanup() { rm -f "$tmp" "$tmp.env"; }
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM

host=$( (hostname || uname -n) 2>/dev/null | tr -cd 'A-Za-z0-9._-' | cut -c1-100)

status=$(curl -sS -o "$tmp" -w '%{http_code}' -X POST \\
  -H 'content-type: application/json' \\
  --data "{\\"code\\":\\"$code\\",\\"host\\":\\"$host\\"}" \\
  "$RATEL_ORIGIN/api/v1/connect/claim") || fail "could not reach $RATEL_ORIGIN."

# A string field of the answer; its values here hold no quote or backslash.
field() {
  sed -n "s/.*\\"$1\\":\\"\\([^\\"\\\\\\\\]*\\)\\".*/\\1/p" "$tmp" | head -n 1
}

case "$status" in
  200) ;;
  400) fail "$code is not a connect code. It looks like RC-XXXXXXXX." ;;
  403) fail "the console refused a new key: $(field error)" ;;
  404) fail "ratel connect is not enabled on $RATEL_ORIGIN." ;;
  410) fail "$code was used or has expired. Create a new one in the Ratel console." ;;
  429) fail "too many attempts. Wait a minute and try again." ;;
  *) fail "$RATEL_ORIGIN answered $status." ;;
esac

key=$(field apiKey)
api=$(field baseUrl)
traces=$(field tracesUrl)
template=$(field traceUrlTemplate)
: >"$tmp"
case "$key" in
  '' | *[!A-Za-z0-9_-]*) fail "the answer from $RATEL_ORIGIN had no usable key." ;;
esac

{
  if [ -f "$ENV_FILE" ]; then
    grep -v -e '^RATEL_API_KEY=' -e '^RATEL_BASE_URL=' "$ENV_FILE" || true
  fi
  printf 'RATEL_API_KEY=%s\\n' "$key"
  printf 'RATEL_BASE_URL=%s\\n' "$api"
} >"$tmp.env" && cat "$tmp.env" >"$ENV_FILE" ||
  fail "could not write $ENV_FILE. The key was not saved: revoke it in Settings > API keys and create a new code."
rm -f "$tmp.env"
printf 'ratel: wrote RATEL_API_KEY to %s\\n' "$ENV_FILE" >&2

ignored=no
if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git check-ignore -q "$ENV_FILE" 2>/dev/null && ignored=yes
elif [ -f .gitignore ] && grep -Eqx '/?\\.env' .gitignore; then
  ignored=yes
fi
if [ "$ignored" = no ]; then
  if [ -s .gitignore ] && [ -n "$(tail -c 1 .gitignore)" ]; then printf '\\n' >>.gitignore; fi
  printf '%s\\n' "$ENV_FILE" >>.gitignore
  printf 'ratel: added %s to .gitignore\\n' "$ENV_FILE" >&2
fi

hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \\n'; }
trace_id=$(hex 16)
span_id=$(hex 8)
end_s=$(date +%s)
body=$(printf '%s' "$TRACE_TEMPLATE" | sed \\
  -e "s/__TRACE_ID__/$trace_id/" -e "s/__SPAN_ID__/$span_id/" \\
  -e "s/__START_NS__/$((end_s - 1))000000000/" -e "s/__END_NS__/\${end_s}000000000/")

sent=$(printf 'header = "Authorization: Bearer %s"\\n' "$key" |
  curl -sS -o /dev/null -w '%{http_code}' -K - -X POST \\
    -H 'content-type: application/json' --data "$body" "$traces") || sent=000
key=
case "$sent" in
  2??) ;;
  *) fail "the key is in $ENV_FILE, but the test trace was refused ($traces answered $sent)." ;;
esac

printf 'ratel: sent a test trace\\n' >&2
printf '%s\\n' "$template" | sed "s/{traceId}/$trace_id/"
`;
}
