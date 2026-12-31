---
name: verify
description: >-
  Start the Ratel platform (web/, OSS edition) on a throwaway Postgres and ClickHouse with the seeded Site Copilot
  project, call the MCP tools get_cost_by_day and run_rql over HTTP, make the first admin on the
  /setup page and sign in, and take screenshots of the Agent health page and of one trace page. Run it before each commit and before each PR that
  changes web/. Use it also to make the proof of work of a PR. It never runs a test suite.
---

# Verify the Ratel platform

One script does the run: `.claude/skills/verify/verify.sh`. It takes about 45 s on a warm
checkout (dependencies installed) and must finish in under 5 minutes.

## 1. Prepare

- Needs: Docker running, `pnpm install` done, `jq`, `python3`, `curl`, `openssl` and `agent-browser` on the `PATH`.
- Test data: the Site Copilot seed (`web/scripts/seed.mts`). It sends synthetic OTLP spans through
  the real traces route. Never use real user data.
- The script makes its own Postgres and ClickHouse (ClickHouse is required). It never touches
  `DATABASE_URL` or `CLICKHOUSE_URL` from `web/.env.local`.

## 2. Run

```sh
VERIFY_OUT=.beluga/scratch/verify .claude/skills/verify/verify.sh
```

- `VERIFY_OUT`: the folder for the proof and the logs. Default: `$TMPDIR/ratel-verify/<time>`.
  Never use a folder that git tracks.
- `--turns N`: the turns to seed. Default 200, enough for a 30-day health reading.
- `--keep`: leave the app and the database up after a PASS. The script prints how to stop them.
- `--no-browser`: skip step 7 (no `agent-browser` needed).
- `--sandboxes`: turn on local sandboxes for the app of the run (see "Local sandboxes" below).
- `--sandbox`: the Playground flow (`FF_EVALS=1`). After step 4, `seed-sandbox.mts` seeds the
  sandbox `support-bot`: seven ready versions (a branch with its pull request, a pull request with no
  known branch, a branch, a commit, a commit with uncommitted changes, and a repeat of the pull request and of the dirty commit that
  only the version id tells apart) and two completed runs, all synthetic. Step 6 also calls
  `sandbox_list` and checks that the newest version is named `fix/refund-once (#123 …` and that the two runs of the
  pull request get different labels. Step 7 also opens the
  Playground and takes `playground.png`, `playground-version-list.png`, `playground-reply.png`,
  `playground-lanes.png` (lane B on the branch version) and, at 390 px wide,
  `playground-lanes-narrow.png` and `playground-version-list-narrow.png`, then the version picker of
  Configuration (`configuration-version-chip.png`, `configuration-version-picker.png`, and
  `configuration-version-chip-older.png`: an older push of the pull request, named by its commit) and the
  Versions page (`versions.png`). No provider runs: a new
  message cannot start, and the reply is a seeded run.
- `--mcp-evals`: evals of an MCP server (with `--sandboxes`). `seed-mcp-server.mts` seeds the server
  `orders` (`mcp-evals/tests/sample-server.ts`) and gives its source in place of GitHub; the app
  builds the image and runs it in real containers. Step 6 checks that a host of the production
  traces stops a run and that a key cannot permit it, then reads the tools and runs an eval of
  direct calls. It also checks that the traces suggest cases only after content reading is on. Step 7
  takes `mcp-evals-list.png`, `mcp-evals-server.png`, `mcp-evals-run.png`, `mcp-evals-suggest.png` (the
  cases from the traces) and `mcp-evals-map.png` (the score on the card of the server).
- `--mcp-agent`: `--mcp-evals`, and an eval of agent tasks. The reference agent runs on the real model of
  `ANTHROPIC_API_KEY` (some cents). One tool result tries to give orders to the agent. Proof:
  `mcp-evals_get_run-agent.json`; `mcp-evals-run.png` is then the run of agent tasks.
- `--incident`: the alert incidents flow (RTL-2425, RTL-2426). Step 6 also calls `list_dashboards`,
  creates the alert "Verify: slow turns" with `change_alert` (p95 latency above 500 ms over a day,
  the first dashboard pinned), waits for the next drain tick (up to 5 minutes), and checks with
  `list_incidents` (`alertId`) and `get_incident` that an incident opened: the pinned dashboard
  first on the incident's window, and matching traces of 500 ms or more. Step 7 also takes
  `incident-alert-banner.png` (the open incident on the alert page), clicks "Open the incident"
  (`incident-page.png`, `incident-page-full.png`), then "Open in Explore" (`incident-explore.png`).
  Then it raises the threshold, checks that the recovery resolves the incident (`resolution:
  recovered`), prints the Slack text of the fire and the recovery to `slack-text.txt`
  (`slack-text.mts`: the real delivery with a notifier that keeps the text; no Slack is called)
  and checks that both link the incident first, and takes `incident-page-resolved.png`.
- `--investigation`: the `--incident` flow with `FF_ALERT_INVESTIGATION=1` (ADR-0033). Before step 5,
  `fake-services.py` starts a fake Anthropic Messages API and a fake Slack Web API on one local port
  (`ANTHROPIC_BASE_URL`, `SLACK_URL`, a fake key and token: the shell's model keys never reach the
  app), and `seed-slack.mts` connects the local organization to the fake workspace and adds the
  channel destination `#verify-alerts`, which the alert posts to. After the incident opens, step 6
  waits for the event triage run (its trigger window is 5 minutes, so this adds about 6 minutes),
  checks with `get_incident` that the investigation is `done` with the fake model's finding and one
  card, and checks in the fake Slack's log (`fake-slack.json`) that the finding is one reply in the
  thread of the alert message (`thread_ts` is the alert message's `ts`). Do not combine it with
  `--slack-chart`: each one starts its own fake Slack.
- `--slack-chart`: the Slack chart of an alert. Before step 5, `fake-slack.mjs` starts a local
  server in Slack's place (`SLACK_URL`; it answers `chat.postMessage`, `conversations.info` (a
  public channel the app is not in), `conversations.join`, `files.getUploadURLExternal`, the upload
  URL and `files.completeUploadExternal`), and `seed-slack-alert.mts` seeds a Slack
  connection of the local organization (a fake token, `files:write` granted), the channel
  `C0VERIFY01` and the rule "Slow answers" (latency p95 above 1 s over 1 day), which fires on its
  first tick. The run sets a throwaway `RATEL_SECRET_KEY`. After step 6, the script waits for the
  app's drain tick and checks the calls in order: the text, the channel check and the join, the
  upload URL, the bytes, then the share with `channel_id` `C0VERIFY01`. Proof: `slack-chart.png` (the uploaded PNG) and
  `slack-calls.jsonl` (each call, the token never written). With `--turns 1500` the last day has
  enough traces for a line.
- `VERIFY_RQL`: another RQL text for step 6. Default: traces by `has_error`.
- `--alerts`: the matching traces of an alert rule (RTL-2424). Step 6 also makes the rule "Slow
  turns" through MCP (`change_alert`: p95 latency above 500 ms over a day), calls
  `get_alert_traces`, runs its RQL text with `run_rql` (each row 500 ms or longer), and waits up to
  3 minutes for the rule to fire (`get_alert` lists the fire with its `tracesHref`). Step 7 also
  takes `alert-matching-traces.png` (the alert page), `alert-traces-page.png` (its "See the
  traces" link: the Turns list with the Duration filter) and `alert-explore.png` (the Explore
  table of the same traces).

The script does these steps. Each step waits for a condition, never for a fixed time:

| Step | What it does | Pass when |
|---|---|---|
| 1 | `postgres:16-alpine` and `clickhouse-server:25.8-alpine` in Docker, tmpfs, free ports | `pg_isready`, ClickHouse `/ping` |
| 2 | `pnpm migrate` | exit 0 |
| 3 | `pnpm seed --turns 200 --drain 4` with `TRACE_TURNS_IDLE_CLOSE_MS=1000` | a project id and a root span |
| 4 | `mint-key.mts`: a project API key for the seeded project | a key that starts with `rtl_` |
| 5 | `pnpm dev --port <free>`, then a wait for the summary sweep (it reads a span once it is 60 s old) | `GET /api/health` answers 200, and ClickHouse holds a trace summary |
| 6 | `POST /api/mcp` `tools/call` of `get_cost_by_day` and `run_rql`; prints both results | `ok: true`, at least one day and one row |
| 7 | `agent-browser`: the first-run login, with Tab to its primary button in both themes, then `/project/<id>/health?days=30` and `/project/<id>/traces/<traceId>` | the focus ring of the button, an admin account after `/setup`, the text "Health score" and "Timeline", then a screenshot of each |
| 8 | stops the app; checks the six Postgres trace tables (`otel_spans`, `otel_logs`, `otel_trace_summaries`, `trace_scores`, `trace_events`, `trace_event_hits`) and the project's ClickHouse `spans`, `traces` and `trace_events` (`table-counts.txt`) | each Postgres table holds 0 rows or is dropped (a later release drops them), and ClickHouse holds rows of each |

### The first-run login (step 7)

The OSS console sends each page to `/setup` while no account exists (ADR-0027). The script does
what a new install's user does:

1. It reads the one-time setup link from `dev.log` (the line `Login: this install has no admin yet`).
2. It opens the link in `agent-browser` and fills the form: the name `Verify`, the email
   `verify@example.com` and a password from `openssl rand`.
3. It submits the form. `/setup` makes the first admin and signs the browser session in.
4. It checks that `local_accounts` has that admin.

Each OSS account is in the one local organization, so the admin sees the seeded project.
The script never prints the password and never writes it to `VERIFY_OUT`. The setup token is in
`dev.log`, but the setup uses it once and it dies with the container. To open more pages after a
`--keep` run, use the same browser session (`agent-browser --session <name>`): it stays signed in.

## 3. Exercise the change

The script covers the main flow. For a change, add the flow that the change touches
(`git diff --name-only origin/main...HEAD`). Run with `--keep`, then:

| Changed area | Flow | Expected result |
|---|---|---|
| `web/src/lib/mcp/operations/*.ts` | call the changed tool with the `mcp_call` shape of `verify.sh` (JSON-RPC `tools/call` to `/api/mcp`, `authorization: Bearer <key>`) | the new or fixed field in `structuredContent` |
| `web/src/lib/synthesis/rql/` | `VERIFY_RQL='<query>' verify.sh` | the expected columns and rows |
| Agent health (`web/src/lib/views/health/`, `app/(console)/project/[projectId]/health/`) | open the health page with `agent-browser --session <name>` (the signed-in session of the run), do the flow, take a screenshot | the changed figure on the page |
| Traces (`app/(console)/project/[projectId]/traces/`) | open the trace page, do the flow, take a screenshot | the changed part of the page |
| Sandboxes (`web/src/lib/views/sandboxes/`, `components/console/sandboxes/`) | `verify.sh --sandbox` | the `playground-*.png` screenshots and `mcp-sandbox_list.json` |
| Evals of MCP servers (`web/src/lib/views/mcp-evals/`) | `verify.sh --mcp-evals` | `mcp-evals_get_run.json` and `mcp-evals-*.png` |
| Alerts and incidents (`web/src/lib/views/alerts/`, `views/incidents/`) | `verify.sh --incident` | `mcp-get_incident-open.json` and `mcp-get_incident.json`: an incident opened, then resolved; `incident-*.png`: the alert banner, the incident page and Open in Explore; `slack-text.txt` |
| Slack alerts (`web/src/lib/views/alerts/slack*.ts`, `chart*.ts`, `web/src/lib/views/slack/`) | `verify.sh --slack-chart` | `slack-calls.jsonl` in order, and `slack-chart.png` |

When no row matches, the main flow of the script is enough.

The seed is fixed: the project id, the trace id and the MCP figures are the same on each run.
The Agent health figures can grow between runs, because `next dev` also drains jobs once it
starts. To check a health figure, compare it with the same page in the same run.

- The cards of the project agent: with `--keep`, `seed-cards.mts` adds one synthetic open card of each kind of
  evidence (`chart`, `fix`, `trace`, `runs`, `eval`, `alert`, `facts`, `why`, `text`), on the runs of the seed. It takes
  the project's slug, `--clear` to remove its earlier cards, and the kinds. It prints the card ids.
  `cd web && pnpm exec tsx ../.claude/skills/verify/seed-cards.mts site-copilot --clear`, with the
  `DATABASE_URL` of the run. The `eval` card needs `FF_EVALS=true` on the app. With `FF_CARD_DECK=1` on
  the app, the cards have the `deck` look (a paper and a picture); without it, the `plain` look.

## Local sandboxes (`--sandboxes`)

Use it when the change touches sandboxes, evals or fix tests (`web/src/lib/views/sandboxes/`,
`views/evals/`, `views/fix-tests/`, `views/eval-gate/`). It uses the local Docker provider that
already exists (`views/sandboxes/adapters/local-docker-provider.ts`): each VM is a privileged
Docker-in-Docker container on this machine. It is for development and proof only. The provider
refuses to run when `NODE_ENV` is `production`, and the Cloud edition accepts it only on
`next dev`. The flag changes no production default: it only sets these variables for the app of
this run:

| Variable | Value | Why |
|---|---|---|
| `SANDBOX_PROVIDER` | `local-docker` | the local Docker provider |
| `SANDBOX_DEPLOYMENT_ID` | `verify-<pid>` | the label of the run's VMs; the cleanup removes only these |
| `SANDBOX_SECRETS_KEY` | 32 random bytes (base64), new on each run | seals the sandbox secrets; never printed |
| `SANDBOX_CALLBACK_URL` | `http://host.docker.internal:<app port>` | the address at which a sandbox reaches the app |
| `SANDBOX_BUNDLE_DIR` | `$VERIFY_OUT/sandbox-bundles` | the pushed bundles; one folder for the web and a worker |
| `FF_EVALS` | `true` | the evals that run on sandboxes |

- Needs: Docker that can run privileged containers (Docker Desktop on macOS does).
  `host.docker.internal` resolves on Docker Desktop. On Linux, give the app's host address in
  `SANDBOX_CALLBACK_URL` yourself.
- The first VM builds the image `ratel-local-vm:<hash>` from `docker:29-dind`: the first start
  takes longer.
- Other switches come from the shell, for example `FF_FIX_REQUESTS=true .claude/skills/verify/verify.sh --sandboxes --keep`
  for the fix tests.
- When `next dev` runs alone it runs the jobs too. A separate worker (`APP_ROLE=worker`) needs the
  same `SANDBOX_*` values, the same `SANDBOX_BUNDLE_DIR` above all.
- A real eval run also needs a sandbox (an agent image pushed to the project) and an eval with
  cases. The seed makes neither. `web/scripts/fix-test-agent` is a sample agent with no model: it
  reads the prompt `support-agent` from Ratel on each run, and its answer follows that prompt. Push
  it with `RATEL_API_KEY=<key> RATEL_BASE_URL=http://localhost:<port>/api/v1 npx @ratel-ai/cli push`
  in its folder.
- With `--keep`, the script prints the command that removes the run's VMs.

## 4. Proof

- The proof is in `VERIFY_OUT`: `agent-health.png`, `trace.png`, `mcp-get_cost_by_day.json`,
  `mcp-run_rql.json`, and the logs `migrate.log`, `seed.log`, `dev.log`.
- For a PR, record the terminal run as a GIF (for example with `vhs`) and put it with the
  screenshots in the `## Proof` section.

## 5. Stop and report

- The script stops `next dev`, removes the Postgres container and closes the browser session on
  exit, also on a FAIL. With `--keep`, stop them with the command that it prints.
- It ends with `PASS` or `FAIL`, the time and the proof folder. On a FAIL, read the log that the
  failed step names.
