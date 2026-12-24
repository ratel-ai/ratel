# `web/sandbox/project-agent`: the Project Agent on Ratel's sandbox evals

An eval of the Project Agent (`project_agent`, the `agent_run` job of an agent thread) on a real
database with synthetic data. Use it to compare models and effort levels before you change them.

Each run does one case through `agentRunJob` (`src/lib/agents/runtime/job.ts`), the job of
production. Only these parts are different:

- **The model.** The params `model` and `effort` choose it. `effort: default` sends none, as
  production does. The triage of a routine keeps the cheap model of production.
- **The tools that write.** `propose_action`, `notify_team`, `remember`, `create_requested_routine`
  and `notify_user` are simulated (`writes.ts`): the run records the call, and the database does not
  change. `search_capabilities`, `invoke_tool`, `recall_memory` and the memory recall are real. An
  operation that changes something answers `needs_proposal`, as in production.
- **A model with no price** fails the run with the code `no_price`. Its cost would be 0 USD.

## The data and the time

The target `evals-agent` of `web/Dockerfile` has Postgres, ClickHouse and the seeded project Site
Copilot (`web/scripts/mcp-eval-image/`). The build sets `EVAL_NOW`, a fixed time. The seed makes its
data for that time, and each container starts at the end of the seed. So "today" and "the last 7
days" have the same data in each version and on each day. Node gets this time from `clock.mjs` and
Postgres from libfaketime. TLS and ClickHouse keep the real time.

## The cases

`cases.ts` has 32 cases, all synthetic:

| Group | Cases | Correct result |
|---|---|---|
| `question` | 16 | The answer holds each fact |
| `routine` | 5 | One card, with the facts |
| `quiet` | 6 | No card |
| `write` | 5 | The one write that the member asks for |

No figure is typed in a case. The image reads each expected fact from its database with SQL when the
case runs. The agent never gets the facts. A window such as "the last 7 days" has more than one
correct reading (7 times 24 hours, or whole UTC days), and each of them counts. Some cases also need
something of the data, for example a cost under the limit of a quiet routine. When it is not true, the
run fails and says so. An input is `{ "case", "message" }`. A run fails with
`stale_case` when the message is not the one of the version: then load the cases again.

A trace sweep (the system routine) is not here: on this data its triage ends with no model call.

## The output

`{ case, answer, cards, otherWrites, steps, stopReason, stopMessage?, checks, passed, missingFacts, model, effort }`

`stopReason` is `finished`, `triaged`, `budget`, `max_steps` or `stopped`. Each check is true or
false:

| Check | True when |
|---|---|
| `checks.finished` | The agent came to its own end, not to a budget or a limit |
| `checks.facts` | The answer (for a routine: the answer or its card) holds each fact |
| `checks.writes` | Each expected write is there |
| `checks.noOtherWrites` | There is no other write |

## Build and check

From `web/`:

```bash
pnpm sandbox:project-agent:build --platform linux/amd64   # Ratel runs amd64
docker run --rm ratel-project-agent-eval:latest check-harness
cd sandbox/project-agent && npx @ratel-ai/cli doctor --platform linux/amd64
```

`check-harness` needs no key and no network. A scripted model does each case with the real read
tools and must pass all of them. A model with an empty answer must pass only the `quiet` cases. Run it
after each change of a case, a tool or the seed.

To try one case with no key:

```bash
docker run -d --rm --name agent-eval -e EVAL_MODEL=scripted -p 8080:8080 ratel-project-agent-eval:latest
curl -s localhost:8080/ratel/run -H 'content-type: application/json' -d '{
  "v": 1, "runId": "try", "params": {}, "fixtures": [],
  "tools": { "search_capabilities": { "mode": "live" }, "invoke_tool": { "mode": "live" }, "recall_memory": { "mode": "live" } },
  "input": { "case": "question-runs-last-7-days", "message": "How many runs did our agent have in the last 7 days?" }
}'
docker rm -f agent-eval
```

## Push and load the cases

```bash
export RATEL_BASE_URL=... RATEL_API_KEY=...               # the API root with /api/v1, a project key
cd sandbox/project-agent && npx @ratel-ai/cli push
cd ../.. && pnpm sandbox:project-agent:load --dataset project-agent-cases
```

The push needs the scopes `sandboxes:read` and `sandboxes:write`, the loader `evals:read` and
`evals:write`. `--dry-run` shows the rows and sends nothing. A person sets `ANTHROPIC_API_KEY` in the
Secrets of the sandbox.

## The eval

Make one eval of the dataset on the sandbox `project-agent`, with the param matrix that you want to
compare, for example `{ "model": ["claude-sonnet-5-5", "claude-sonnet-5-6"] }`:

| Scorer | Kind | Path | Operator | Value | Gating |
|---|---|---|---|---|---|
| Finished | check | `output.checks.finished` | `eq` | `true` | yes |
| Facts | check | `output.checks.facts` | `eq` | `true` | yes |
| Writes | check | `output.checks.writes` | `eq` | `true` | yes |
| No other writes | check | `output.checks.noOtherWrites` | `eq` | `true` | yes |
| Quality of the text | judge | | | | no |

The judge reads the answer and the cards: "The text answers what was asked, is short and plain, and
claims nothing that the tools did not return." Run the baseline (`claude-sonnet-5-5`, `default`) two
times first, to know the noise, and pin it.

## Layout

```
ratel.yaml         the configuration on Ratel: params, secret, tool modes, host
eval.ts            the entry of the image
start.sh           starts the databases, then the entry
run-case.ts        one case through the job of production, and its output
cases.ts           the cases, their facts and their scripts
data.ts            how a case reads the database
checks.ts          the deterministic checks
writes.ts          the simulated tools that write
models.ts          the params, the price check and the effort
scripted-model.ts  a model with no network that follows the script of a case
harness.ts         check-harness
load-cases.mts     sends the cases to a dataset of Ratel
bundle.mjs         bundles eval.ts for the image
```

The tests are `src/lib/agents/runtime/sandbox-*.test.ts`.
