#!/bin/sh
# Prints a one-time link that opens the demo of a self-hosted Ratel without a password.
#
#   cd ~/ratel && sh scripts/demo-link.sh
#
# Run it in the install directory, with sudo when Docker needs it. `install.sh --demo` runs it once
# and prints the link; run it again for a new link, on each new browser. The link signs the browser
# in as the demo visitor, a member with no password, and works once, for 15 minutes. It works only
# with RATEL_DEMO_LAUNCH=1 in .env (the installer sets it for a private install with --demo), an
# admin, and only demo projects: the console closes it, and every session of it, as soon as the
# install holds a project that is not a demo (docs/adr/0027-open-source-login.md).
#
# The token is made inside Postgres, so it is on no command line. The database keeps its SHA-256.
set -eu

fail() {
  printf 'demo-link.sh: %s\n' "$1" >&2
  exit 1
}

[ $# -eq 0 ] || fail "usage: sh scripts/demo-link.sh"
cd "$(dirname "$0")/.."

env_value() {
  found=$(sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1)
  echo "${found:-$2}"
}

[ "$(env_value RATEL_DEMO_LAUNCH 0)" = 1 ] ||
  fail "demo links are off here. They are for a private install with the demo: rerun install.sh with --demo, or sign in."

# One statement: the checks, the token and its hash. It answers the token, or why there is none.
answer=$(
  docker compose exec -T db psql -U ratel -d ratel -At -v ON_ERROR_STOP=1 <<'SQL'
with state as (
  select
    exists (select 1 from projects where is_demo) as demo,
    exists (select 1 from projects where not is_demo) as real_data,
    exists (
      select 1 from local_accounts where role = 'admin' and external_id <> 'demo-visitor'
    ) as admin
),
made as (
  select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') as token
),
kept as (
  insert into local_demo_launches (token_hash)
  select encode(sha256(convert_to(made.token, 'UTF8')), 'hex')
  from made, state
  where state.demo and not state.real_data and state.admin
)
select case
  when not admin then 'refused:setup'
  when real_data then 'refused:real-data'
  when not demo then 'refused:no-demo'
  else (select token from made)
end as answer
from state;
SQL
) || fail "the database has no demo links: this Ratel release is older than them, or Ratel is not running here (docker compose ps). Sign in instead."

case "$answer" in
  refused:setup) fail "this install has no admin yet. Make one first, with the setup link in: docker compose logs web | grep setup" ;;
  refused:real-data) fail "this install holds projects that are not demos, so the demo link stays closed. Sign in instead." ;;
  refused:no-demo) fail "the demo data is not loaded. Load it with: docker compose --profile demo run --rm demo" ;;
esac
printf '%s\n' "$answer" | grep -Eq '^[0-9a-f]{64}$' || fail "the database did not make a token."

base=$(env_value BASE_URL "http://localhost:$(env_value RATEL_PORT 3000)")
printf 'Open the demo: %s/demo?token=%s\n' "${base%/}" "$answer"
printf 'It works once, for 15 minutes. For a new link, run this script again.\n'
