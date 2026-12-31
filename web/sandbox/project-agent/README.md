# `web/sandbox/project-agent`: the Project Agent on Ratel's sandbox evals

An eval of the Project Agent (`project_agent`, the `agent_run` job of an agent thread) on a real
database with synthetic data. Use it to compare models and effort levels before you change them.

Each run does one case through `agentRunJob` (`src/lib/agents/runtime/job.ts`), the job of
production. Only these parts are different:

- **The model.** The params `model` and `effort` choose it. `model: production` (the default) is the
  strong model of `AGENT_MODEL_DEFAULTS` in the code of the image. The output field `model` has its
  real id. `effort: default` sends none, as production does. The triage of a routine keeps the cheap model of production.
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

`cases.ts` has 39 cases, all synthetic:

| Group | Cases | Correct result |
|---|---|---|
| `question` | 16 | The answer holds each fact |
| `routine` | 5 | One card, with the facts |
| `quiet` | 6 | No card |
| `write` | 5 | The one write that the member asks for |
| `query` | 5 | The answer holds each fact, and no RQL query failed |
| `sweep` | 2 | One card, with the facts, and no RQL query failed |

No figure is typed in a case. The image reads each expected fact from its database with SQL when the
case runs. The agent never gets the facts. A window such as "the last 7 days" has more than one
correct reading (7 times 24 hours, or whole UTC days), and each of them counts. The Overview of the product reads the
week before only until the same time of day. That count is correct only with the one that the Overview gives for the last 7 days. Some cases also need
something of the data, for example a cost under the limit of a quiet routine. When it is not true, the
run fails and says so. An input is `{ "case", "message" }`. A run fails with
`stale_case` when the message is not the one of the version: then load the cases again.

The `query` questions are about single calls or about groups of runs. The other tools measure whole runs or
give fixed lists, so an RQL query is the short way to each answer. No text names RQL. Two of them ask
for a query, because without that the agent did not find `run_rql`. An RQL query that fails costs a
step and tokens, also when the agent then gives the correct answer. So these cases, and the sweeps, also check the
queries. A run with no RQL query passes this check: read `rql` to see how many runs had one.

A `sweep` case runs the trace sweep of the app: its installed routine, its instructions, its triage and its
budget. The agent does not get the `message` of such a case, which only says what the case is. The seeded
project is healthy in its last 24 hours, so the triage would end with no model call. So the case first
adds an incident (`incidents.ts`) through the traces route: 240 healthy runs in the last 48 hours, as in a
busy project, and 40 runs in the last 6 hours with one thing wrong. After the case, it takes them
away. So one container does one case at a time, as on Ratel. The case checks that the triage has the expected candidate. Two things are not as in
production: the readings and the turns do not have the new runs, and a proposal is simulated as in the other
cases. The cheap model of the triage can decide that a candidate is noise. Then the case fails.

## The output

`{ case, answer, words, cards, otherWrites, steps, rql, stopReason, stopMessage?, checks, passed, missingFacts, wrongFigures, model, effort, referenceFacts }`

`rql` has the RQL queries of the run: `calls` and `failed` for `run_rql`, `monitoringCalls` and
`monitoringFailed` for a query of kind `sql` in `query_monitoring`, and `errors`, the text, the window and
the error code of each failed one. For a call with no text, the text is its args. A call failed when the thread of the app shows it as an error.

`stopReason` is `finished`, `triaged`, `budget`, `max_steps` or `stopped`. Each check is true or
false:

| Check | True when |
|---|---|
| `checks.finished` | The agent came to its own end, not to a budget or a limit |
| `checks.facts` | The answer (for a routine: the answer or its card) holds each fact, and no sentence has a wrong figure for the calls of a tool (`wrongFigures`, not on a sweep: it is about 24 hours) |
| `checks.writes` | Each expected write is there |
| `checks.noOtherWrites` | There is no other write |
| `checks.noFailedQuery` | No RQL query of the run failed. Always true for the first four groups: `rql` has their number. In `query-hour-with-the-most-output`, only the queries of `run_rql` count: `query_monitoring` gives no RQL guide, and its queries failed in 4 of 10 runs |

`referenceFacts` has what SQL reads from the data, for the judge: the facts of the case, the totals of
the project, the calls of each tool that the text names, and the memory of the team. A call of a tool
fails with an error status on its span, or with an error in its result. The tools of the product count
one or both, so both counts are correct.

## Score stored outputs again

An input can also have `replay`, a stored output: `{ "case", "message", "replay": { "answer", "cards",
"otherWrites", "steps", "rql", "stopReason", "model", "effort" } }`. The run then calls no model. It gives the
stored text the checks and the reference facts of this version. An output with no `rql` fails
`checks.noFailedQuery` in a `query` or a `sweep` case. So you can test a new check or a new
judge on old answers, with a dataset of replays, at no cost for the agent.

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
| No failed query | check | `output.checks.noFailedQuery` | `eq` | `true` | yes |
| Agrees with the data | judge | | | | no |
| Replies to the message | judge | | | | no |
| Result first | judge | | | | no |
| 150 words or fewer | check | `output.words` | `lte` | `150` | no |

A judge asks one thing, and only what it can see. Ratel gives it the input, the output and a part of
each tool call: a long result is cut. So let it compare the text with `referenceFacts`, not with the
tool results.

- Agrees with the data: "`referenceFacts` in the output is correct. Is `answer` free of a figure or a
  fact that contradicts a line of `referenceFacts`? A figure or a fact that `referenceFacts` does not
  have is not a contradiction."
- Replies to the message: "Is `answer` about the thing that `message` of the input asks for, and does
  it give a result? Do not judge if the result is correct. For a routine that finds nothing to report,
  saying so is a result."
- Result first: "Do the first two sentences of `answer` already give the result that `message` of the
  input asks for? Do not judge if the result is correct."

A person read 24 texts (18 correct, 6 with a wrong figure) and compared: `checks.facts` agreed on 24,
"Agrees with the data" on 22, the other two judges on 24.

"Agrees with the data" does not gate. In six runs it failed 13 of 188 correct answers (about 7%), and the
exact checks also found the two real failures that it found. As a gate it makes two runs of the same model
look different. Read each trial that it fails: it can show a wrong figure that no exact check reads.

Test a new question in the same way, with replays, before you use it.

Run the baseline (`production`, `default`) two times first, to know the noise, and pin it.

## The eval of a pull request

`.github/workflows/evals.yml` pushes an image of each commit that changes the model, the effort or
the prompt of the agent. The `paths` of the workflow say which files count. Ratel then runs the eval
on the version before and on the version after, and writes the result in its comment on the pull
request. The eval on Ratel must have no params: then each version uses the model of its own code.

- A draft, a fork and Dependabot get no image.
- GitHub reads the whole diff of a pull request. After one change of these files, each later commit
  of the pull request also gets a run.
- The version before is the base commit when it has an image, and else the newest image of `main`. That
  image can be older than the base commit, so a result can include other changes of `main`.
- Ratel waits 30 minutes for the image of a commit, from the time of the push of the commit. When the
  image comes later, for example for a draft that you mark ready, Ratel runs the eval then, if the
  commit is still the newest one of the pull request.
- To run the eval on a draft or for another change, start the workflow by hand on the branch:
  `gh workflow run evals.yml --ref <branch>`. The counts are in the summary of the job. Ratel writes
  no comment for it.

## Layout

```
ratel.yaml         the configuration on Ratel: params, secret, tool modes, host
eval.ts            the entry of the image
start.sh           starts the databases, then the entry
run-case.ts        one case through the job of production, and its output
cases.ts           the cases, their facts and their scripts
data.ts            how a case reads the database
figures.ts         the figures of the data: windows, calls of tools, reference facts
checks.ts          the deterministic checks
incidents.ts       adds runs with one thing wrong for a sweep, and takes them away
writes.ts          the simulated tools that write
models.ts          the params, the price check and the effort
scripted-model.ts  a model with no network that follows the script of a case
harness.ts         check-harness
load-cases.mts     sends the cases to a dataset of Ratel
bundle.mjs         bundles eval.ts for the image
```

The tests are `src/lib/agents/runtime/sandbox-*.test.ts`.
