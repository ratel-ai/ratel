#!/bin/sh
# Gives one account of a self-hosted Ratel a new password, for a person who is locked out.
#
#   cd ~/ratel && sh scripts/reset-password.sh admin@localhost
#
# Run it in the install directory, with sudo when Docker needs it. It makes a new password,
# stores its hash, ends the account's sessions, and prints the password once. The person signs
# in with it; there is no email. It needs the running `web` and `db` containers and nothing else.
set -eu

fail() {
  printf 'reset-password.sh: %s\n' "$1" >&2
  exit 1
}

if [ $# -ne 1 ] || [ -z "$1" ]; then fail "usage: sh scripts/reset-password.sh <email>"; fi
EMAIL=$1
cd "$(dirname "$0")/.."

# The same hash as web/src/lib/adapters/oss/accounts/password.ts (`scrypt$N$r$p$salt$key`); its
# test checks that the two agree. Prints the new password, then its hash.
# shellcheck disable=SC2016 # JavaScript, not shell: nothing here is meant to expand.
# --- hash:start
HASH_JS='
const { randomBytes, scryptSync } = require("node:crypto");
const N = 2 ** 15, R = 8, P = 1;
const password = randomBytes(18).toString("base64url");
const salt = randomBytes(16);
const key = scryptSync(password, salt, 32, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
console.log(password);
console.log(["scrypt", N, R, P, salt.toString("base64url"), key.toString("base64url")].join("$"));
'
# --- hash:end

made=$(printf '%s' "$HASH_JS" | docker compose exec -T web node -) ||
  fail "could not reach the web container. Is Ratel running here? Try: docker compose ps"
PASSWORD=$(printf '%s\n' "$made" | sed -n 1p)
HASH=$(printf '%s\n' "$made" | sed -n 2p)
case "$HASH" in
  'scrypt$'*) ;;
  *) fail "the web container did not make a hash." ;;
esac

# psql fills :'email' and :'hash' as quoted literals, so neither can change the statement.
changed=$(
  docker compose exec -T db psql -U ratel -d ratel -At -v ON_ERROR_STOP=1 \
    -v "email=$EMAIL" -v "hash=$HASH" <<'SQL'
with account as (
  update local_accounts set password_hash = :'hash'
  where email = lower(btrim(:'email'))
  returning id
),
ended as (
  delete from local_sessions where account_id in (select id from account)
)
select count(*) from account;
SQL
) || fail "the database refused the change. Read: docker compose logs db"

[ "$changed" = 1 ] || fail "no account has the email $EMAIL. Nothing changed."

printf 'New password for %s: %s\n' "$EMAIL" "$PASSWORD"
printf 'Shown once. Every session of this account has ended.\n'
