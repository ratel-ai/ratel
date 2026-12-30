# `lib/synthesis/metrics`

One metric catalog and the one function that runs a query object (`lib/contracts/query.ts`).
Dashboards and alerts both call it. Kind `sql` (RQL text) runs here too, through a seam that
`synthesis/rql` fills.

| File | Holds |
|---|---|
| `catalog.ts` | the entries: what the contract allows of each measure, how it reads and where it comes from; pure, safe for the browser, so the forms are built from it |
| `content-access.ts` | pure: `capturedRead(query, pageFilter)`, the first read of captured text in a query that is not RQL text: a filter, a dimension or a group-by on a captured property, a funnel step on a captured attribute, the start `intent`, the kind `clusters`. `runnableQuery` refuses it (`no_content_access`) when the scope's `content` is `withheld`. The keys are those of RQL (`rql/domain/captured-keys.ts`) |
| `query.ts` | `runQuery(projectId, query, scope, db)`: a query object of any kind over a window, narrowed by the filter of what it is part of (a dashboard), after it refuses a trace property of the query or of the page that the project does not index (`property_not_indexed`, with the name and the fix); and the metric kind (a group-by of a trace property reads its value in `properties`; user and session read `end_user_id` and `session_id`; task reads `trace_tasks`, one group per task). The traces and the scores are read from ClickHouse (`clickhouse.ts`), the context measures from Postgres |
| `steps.ts` | `loadTraceSteps`: the newest matching traces with the tools, skills, agents, MCP servers and models they went through, in order, from the ClickHouse `spans` (a skill also from its `skill_invoke` event in `trace_events`). At most 2,000 traces per run and 200 steps per trace; the result says how many matched |
| `flow.ts` | the flow kind: the moves between tools, skills or agents, counted in traces by step |
| `step-flow.ts` | the step flow kind: per step, forward from the start or back from the first visit of one node. The start is each trace's first agent, or the intent its first placed turn is in (`trace_turn_topics`); a trace without one is "No agent" or "No intent". Marks a node that fails (3 visits and 20%) or is slow (the p95 over 10 s and 5 times the median step). The first agent and the traces' events come from ClickHouse; the turns and intents from Postgres |
| `step-flow-columns.ts` | the step paths folded into columns, links, a bucket per column, Ended and Later; pure, safe for the browser, so a widget unfolds with the query's own arithmetic |
| `funnel.ts` | the funnel kind, pure: how many steps a trace passed. `views/scorers/funnel` reads the traces and fills `metricSeams.funnel`, because it needs the check engine and the scorer results |
| `clusters.ts` | the shape of the clusters kind's answer; `views/dashboards/clusters` fills `metricSeams.clusters` |
| `query.ts` (kind `sql`) | `SqlResult`: the columns with their RQL types, the rows as arrays, `truncated`. `synthesis/rql/query` fills `metricSeams.sql` on import, and checks the RQL version |
| `groups.ts` | a group-by of the flow, step flow, funnel and geography kinds: `topGroupValues` (one bounded query on the ClickHouse `traces`: the values of the most traces in the window under the query's and the page's filters, a task by `trace_tasks`, the traces without a value as one group, and how many values there are), `runGrouped` (each value's query, `GroupedResult` with the values left out; the small queries of one project take a place in a gate of the process, `GROUP_QUERIES_PER_PROJECT` = 2, whatever widget or tool asks, and a failed one is null) |
| `group-query.ts` | `groupQuery`: the query of one value, one more clause (its value, `withoutProperties` or `without` for none) and no group-by; safe for the browser |
| `geography.ts` | the geography kind: a measure by country, or by region of one country, from the codes on the ClickHouse `traces` |
| `test-support.ts` | the trace fixture: test data in ClickHouse: spans as ingest stores them, with the summaries the sweep builds of them; `update` runs SQL on the staged spans and summaries, and `copyToClickHouse` copies the scorers, the turns' task lists and the events with their metrics a test inserted in Postgres |

## Catalog

| Metric | Source | Unit | Aggregations | Dimensions | Filter | Buckets |
|---|---|---|---|---|---|---|
| `trace_count` | `traces` | count | count | model, service, environment, agent, tool, finish_reason | yes | hour, day |
| `error_rate` | `traces` | ratio | rate | same | yes | hour, day |
| `latency` | `traces` | ms | p50, p95 | same | yes | hour, day |
| `tokens` | `traces` | tokens | sum, avg | same | yes | hour, day |
| `cost` | `traces` | usd | sum, avg | same | yes | hour, day |
| `tool_call_count` | `traces` (`tool_calls`) | count | sum, avg, p50, p95 | same | yes | hour, day |
| `step_count` | `traces` (`llm_calls`) | count | sum, avg, p50, p95 | same | yes | hour, day |
| `ttft` | `traces` (`ttft_ms`) | ms | p50, p95 | same | yes | hour, day |
| `context_tokens` | `event_metrics` | tokens | sum | none | no | day |
| `context_cost` | `event_metrics` | usd | sum | none | no | day |
| `scorer_pass_rate` | `scores` | ratio | rate | scorer, model, service, environment | yes, and by scorer | hour, day |
| `scorer_average` | `scores` | score | avg | same | same | hour, day |
| `scorer_count` | `scores` | count | count | same | same | hour, day |

## Rules

- Buckets are UTC. A window of 3 days or less is read by the hour, else by the day.
- The error rate is the run's own outcome (`root_error`, else `has_error`), as on the Traces KPI band.
- `tool_call_count` and `step_count` leave out a trace stored before migration 0120 (null column), never count it as 0. `finish_reason` is the reason of the run's last model call. `ttft` reads a trace's slowest time to first token, so one provider stall shows; a trace without a streamed call is left out.
- A query groups by two dimensions at most. Each series has one `groups` value per dimension.
- A grouped result keeps the 10 groups with the highest total. A trace with two models counts once in
  each. A trace without the property is in no group.
- The filter of the scope is one more clause of the query's own (`withClause`): every clause must match. A measure that cannot be filtered
  ignores the first.
- A filter on the grouped property keeps only the groups it names.
- `total` is read over the whole window. It is not the sum of the buckets.
- Nothing to read is 0 for a count or a sum, and null for a rate, an average or a percentile. `samples`
  says how many rows are behind a total.
- The pass rate reads the pass or fail results, the average reads the 1 to 5 results. The time of a
  result is its trace's start.
- The scores belong to a higher layer. The ClickHouse read joins them to `scorers`.
- A query the contract does not allow throws `QueryError`. A refusal of RQL (kind `sql`) carries
  `detail: { code, fix }` and the message as RQL wrote them: a compile error, a run error and `rql_version` (a version newer than the server's). The
  filter of the scope keeps the rows whose trace matches (`synthesis/rql`).
- Kind `sql` reads the window of the scope as the window of the query: a time condition in the text
  narrows it. It reads through the RQL pool, never the `db` argument, and ignores `scope.by`.

## Add an entry

1. Add the measure to `MEASURES` in `contracts/query.ts`, and its unit, source and description to
   `READS` in `catalog.ts`. Run `pnpm --filter @ratel/platform schemas:generate`.
2. Add what it reads off one source row to `clickhouse.ts` (a context measure: `CONTEXT_MEASURES`
   in `query.ts`).
3. A new table is a new source in `clickhouse.ts`.
4. Add its expected series to `metrics.integration.test.ts`, and its row above.

The trace data is read from ClickHouse (ADR-0025): `clickhouse.ts` holds each widget read over it: the metric form's aggregate (`aggregateCh`, for the traces and the scores; the context measures read `event_metrics` in Postgres), the newest traces and their span steps (`steps.ts`), the first agent of a step flow, the values of a group-by and the located traces of the map. Each read takes `telemetryReadClient()` (`platform/clickhouse/read-store.ts`).
