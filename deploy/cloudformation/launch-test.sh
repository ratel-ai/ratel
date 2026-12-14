#!/bin/sh
# Launches one of the CloudFormation templates for real, checks it from outside, and deletes it.
# It creates paid resources in the AWS account of your credentials: use a test account, never one
# that holds production. The workflow deploy-launch-test.yml runs it on demand.
#
#   deploy/cloudformation/launch-test.sh playground
#   deploy/cloudformation/launch-test.sh production
#   deploy/cloudformation/launch-test.sh kafka
#
# Environment: AWS_REGION (default eu-west-1), RATEL_VERSION (the release to run; default: the
# template's own), KEEP=1 (leave the stack up after the checks, to look at it).
set -eu

tier=${1:-}
region=${AWS_REGION:-eu-west-1}
here=$(cd "$(dirname "$0")" && pwd)
stack="ratel-launch-test-$tier-$(date -u +%m%d%H%M%S)"

case "$tier" in
  playground) template=ratel.yaml ;;
  production | kafka) template=ratel-production.yaml ;;
  *) echo "usage: launch-test.sh playground|production|kafka" >&2; exit 2 ;;
esac

say() { printf '%s %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
fail() { say "FAILED: $*"; failed=1; }
failed=0

# One parameter as CloudFormation's JSON; values here hold no quote or backslash.
param() { printf '{"ParameterKey":"%s","ParameterValue":"%s"}' "$1" "$2"; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
case "$tier" in
  playground)
    # The proxy login of the test stack: random, used for this run only and never printed.
    login=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
    params=$(param LoginPassword "$login")
    [ -z "${RATEL_VERSION:-}" ] || params="$params,$(param Version "$RATEL_VERSION")"
    ;;
  production | kafka)
    # The first API key of the test stack: random, used for this run only and never printed.
    key="rtl_$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
    params="$(param AdminEmail launch-test@example.com),$(param OrgName LaunchTest),$(param BootstrapApiKey "$key")"
    [ -z "${RATEL_VERSION:-}" ] || params="$params,$(param Version "$RATEL_VERSION")"
    [ "$tier" != kafka ] || params="$params,$(param Kafka true)"
    ;;
esac
printf '[%s]\n' "$params" > "$work/params.json"

say "creating $stack from $template in $region"
aws cloudformation create-stack --region "$region" --stack-name "$stack" \
  --template-body "file://$here/$template" --parameters "file://$work/params.json" \
  --capabilities CAPABILITY_IAM --on-failure DO_NOTHING \
  --tags Key=purpose,Value=ratel-launch-test >/dev/null

delete_stack() {
  if [ "${KEEP:-0}" = 1 ]; then
    say "KEEP=1: $stack stays. Delete it with: aws cloudformation delete-stack --region $region --stack-name $stack"
    return
  fi
  say "deleting $stack"
  aws cloudformation delete-stack --region "$region" --stack-name "$stack"
  aws cloudformation wait stack-delete-complete --region "$region" --stack-name "$stack" \
    || fail "the stack did not delete: look at it in the console"
  # The production template leaves these on purpose (a final snapshot of each store).
  if [ "$tier" != playground ]; then
    for id in $(aws rds describe-db-snapshots --region "$region" --snapshot-type manual \
      --query "DBSnapshots[?starts_with(DBSnapshotIdentifier, '$stack')].DBSnapshotIdentifier" --output text); do
      aws rds delete-db-snapshot --region "$region" --db-snapshot-identifier "$id" >/dev/null
      say "deleted the final database snapshot $id"
    done
    for id in $(aws ec2 describe-snapshots --region "$region" --owner-ids self \
      --filters "Name=tag:aws:cloudformation:stack-name,Values=$stack" --query 'Snapshots[].SnapshotId' --output text); do
      aws ec2 delete-snapshot --region "$region" --snapshot-id "$id"
      say "deleted the final ClickHouse snapshot $id"
    done
  fi
}

if ! aws cloudformation wait stack-create-complete --region "$region" --stack-name "$stack"; then
  fail "the stack did not reach CREATE_COMPLETE"
  aws cloudformation describe-stack-events --region "$region" --stack-name "$stack" \
    --query "StackEvents[?ResourceStatus=='CREATE_FAILED'].[LogicalResourceId,ResourceStatusReason]" --output text
  delete_stack
  exit 1
fi
say "CREATE_COMPLETE"

url=$(aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
  --query "Stacks[0].Outputs[?OutputKey=='Url'].OutputValue" --output text)
say "url: $url"

# The stack waits for a healthy app, so health answers at once: no retry here on purpose.
code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$url/api/health" || true)
if [ "$code" = 200 ]; then say "health: 200"; else fail "health answered $code right after CREATE_COMPLETE"; fi

# The ingest route is reachable and asks for a project key.
code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{}' "$url/v1/traces" || true)
if [ "$code" = 401 ]; then say "POST /v1/traces without a key: 401"; else fail "POST /v1/traces without a key answered $code, not 401"; fi

# The console is not open to a visitor.
code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$url/" || true)
case "$tier:$code" in
  playground:401) say "console without the proxy login: 401" ;;
  production:30[2378] | kafka:30[2378]) say "console without a session: redirect to the sign-in ($code)" ;;
  *) fail "the console answered $code to a visitor" ;;
esac

# Production: one trace goes in with the first API key, and RQL reads it back. The route answers
# 200 when it stored the trace and 202 when a queue holds it (Kafka, or the Postgres queue), so
# the read waits for the worker.
if [ "$tier" != playground ]; then
  trace=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  now="$(date +%s)000000000"
  cat > "$work/trace.json" <<JSON
{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"launch-test"}}]},
 "scopeSpans":[{"spans":[{"traceId":"$trace","spanId":"0123456789abcdef","name":"chat","kind":3,
 "startTimeUnixNano":"$now","endTimeUnixNano":"$now","attributes":[
 {"key":"gen_ai.operation.name","value":{"stringValue":"chat"}},
 {"key":"gen_ai.request.model","value":{"stringValue":"claude-sonnet-4-6"}},
 {"key":"gen_ai.usage.input_tokens","value":{"intValue":"1200"}},
 {"key":"gen_ai.usage.output_tokens","value":{"intValue":"180"}}]}]}]}]}
JSON
  code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' -X POST "$url/v1/traces" \
    -H "Authorization: Bearer $key" -H 'Content-Type: application/json' --data-binary "@$work/trace.json" || true)
  case "$code" in
    200 | 202) say "POST /v1/traces with the key: $code" ;;
    *) fail "POST /v1/traces with the key answered $code, not 200 or 202" ;;
  esac

  cat > "$work/rql.json" <<JSON
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"run_rql","arguments":{"text":"select count(*) as traces from traces"}}}
JSON
  seen=0
  tries=0
  while [ "$tries" -lt 24 ]; do
    tries=$((tries + 1))
    curl -s -m 20 -X POST "$url/api/mcp" -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
      -H 'Accept: application/json, text/event-stream' --data-binary "@$work/rql.json" > "$work/rql-answer.txt" || true
    # The answer is JSON, or one `data:` line of an event stream.
    seen=$(sed -n 's/^data: //p; /^{/p' "$work/rql-answer.txt" | head -1 \
      | jq -r '.result.structuredContent | if .ok then (.data.rows[0][0] // 0) else 0 end' 2>/dev/null || echo 0)
    case "$seen" in '' | *[!0-9]*) seen=0 ;; esac
    [ "$seen" -ge 1 ] && break
    sleep 5
  done
  if [ "$seen" -ge 1 ]; then
    say "run_rql counts $seen trace after $tries tries"
  else
    fail "run_rql did not see the trace in 2 minutes: $(head -c 300 "$work/rql-answer.txt")"
  fi
fi

delete_stack
if [ "$failed" != 0 ]; then say "FAILED: $tier"; exit 1; fi
say "PASSED: $tier"
