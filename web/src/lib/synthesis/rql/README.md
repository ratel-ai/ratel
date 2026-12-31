# `lib/synthesis/rql`

RQL (Ratel Query Language) is Ratel's read-only query language over trace data. The RQL compiler
([ADR-0011](../../../../../docs/adr/0011-rql-query-language.md)): RQL text to a
checked query, or to an error with a fix. The compiler has no database access. The runner
(`run.ts`) prints the checked query as ClickHouse SQL over the views of the database `rql` and runs
it as the user of RQL (`CLICKHOUSE_RQL_PASSWORD`). ClickHouse is the one engine of RQL: every table
and every path (the console, `run_rql`, alert rules) reads it.
`query.ts` makes RQL kind `sql` of the query object. The module has no background work and no
`register.ts`.

```ts
compileRql(text, { now, content, window?: { from, to, by? }, filter?, console?, properties?: { indexed, detected? } | "any", project? }): Promise<
  | { ok: true, query, columns: { name, type }[], table, window: { from, to }, limit, ownLimit, oneRow }
  | { ok: false, error: { code, message, fix, at?, property?, retryAfterMs? } }>
describeRqlSchema(properties?): RqlSchemaDescription   // for describe_rql_schema
rqlGuide(now?): string                                 // for the search of the Project Agent
runRql(compiled, { projectId }, deps?):
  | { ok: true, columns: { name, type }[], rows: unknown[][], truncated: boolean }
  | { ok: false, error: { code, message, fix } }
```

| File | Holds |
|---|---|
| `compile.ts` | the entry point: `compileRql` with the `pgsql-ast-parser` adapter, `describeRqlSchema`, the public types |
| `domain/catalog.ts` | pure: `RQL_VERSION`, the six tables (columns, types, descriptions, hints, the totals of `sessions` and `users`, the `knownColumn` of a window by known time) and the functions |
| `domain/limits.ts` | `RQL_LIMITS`: the window (24 hours by default, 30 days at most for `run_rql` with 10 minutes of tolerance, 372 days for a console run), the rows (100 by default, 1000 at most), the text (4000 characters), the output columns (50, each column of `*` counts), a list (100 items), the depth of an expression (200), a cell (2000 characters), a result (1 MB of JSON), the parse time of one text (250 ms) and of the saved texts of one usage count (1 s, and 100,000 characters), the timeout (10 s) and the parallel queries of one project (2) |
| `domain/guard.ts` | pure: the checks before the parse, in linear passes: the text length, a `$` that is not a parameter and an escape string (`E'...'`) where the library lexer starts a token (quoted text, a quoted name and a `--` comment hide them; a block comment does not), a number with a letter or `_` directly after it (`1e3`, `1_000`, `0x1F`: `invalid_literal`; a block comment hides it too), a second statement after `;`, a list over 100 items, parentheses over 200 deep. `passesGuard(text)` is the same check as a boolean |
| `domain/result.ts` | pure: the cell cut and the byte cap of a result, and the row size the executor counts |
| `domain/result-shape.ts` | pure: `resultShape(select)`, what the rows of a checked query are for a table of the console. `entity`: each row is one trace (`traces` with `trace_id`), one session (`sessions` with `session_id`) or one span (`events` or `tool_calls` with `trace_id` and `span_id`), with the position of its ids; null when the query groups, repeats a row with `each`, or does not select the id. `columns`: the page each output links to (only an output that reads the real id column, also through a subquery; a span only with its trace), its unit (milliseconds or US dollars, kept by sums, averages, percentiles and differences) and the column it is under its own name. An output name alone never makes a link. `tests/result-shape.test.ts` |
| `domain/ast.ts` | the parsed tree the parser port gives, with a `foreign` node for each refused construct |
| `domain/check.ts` | pure: the parsed tree to a typed tree of catalog names and literal values, or the error |
| `domain/dialect/clickhouse.ts` | pure: prints ClickHouse SQL from the checked query (`printClickHouse`), for the views of the database `rql`; names are quoted catalog names, outputs are `c1`, `c2`..., values are typed parameters `{pN:Type}` (`clickHouseParams` names them). RQL keeps the meaning of standard SQL, and where ClickHouse differs the print gives the standard answer: an aggregate over no row is null (`-OrNull`), `percentile` is `quantileExactInclusive`, `time_bucket` counts from a Monday at midnight UTC, `contains` is `has` and never finds a null, `count_if` and `rate` read a null as false, `first`, `last`, `arg_min` and `arg_max` are `argMinIf` or `argMaxIf` on the pair (by, value), `lead` and `lag` are `leadInFrame` and `lagInFrame` over the whole frame, `each` is one `ARRAY JOIN arrayDistinct` per list, a missing map key is null, a division by zero is an error, `IN` is a chain of equalities, and the null order is always printed. Each query runs with `CLICKHOUSE_RQL_SETTINGS` (`prefer_column_name_to_alias`: an output `sum(x) as x` hides no column). `cutCellsClickHouseSql` cuts each long cell in the database (a list or a map comes back as its marked JSON), `decodeClickHouseRow` reads the cells back, and `clickHouseErrorKind` maps a ClickHouse error code to timeout, permission, read only or failed (`RqlQueryError` of `ports/executor.ts`). `tests/clickhouse-printer.integration.test.ts` runs each function on a ClickHouse server (`TEST_CLICKHOUSE_URL`) |
| `domain/version.ts` | `RQL_VERSION` alone, so a browser bundle that writes a query of kind sql does not take the catalog |
| `domain/page-filter.ts` | pure: `RqlPageFilter` (the console's trace filter, trace properties included), its conditions on `rql.traces`, and the values it keeps of each list for `each` |
| `domain/properties.ts` | pure: `RqlProperties` (the project's indexed and detected names, which the caller reads: the compiler has no database), `propertyRefusal` (a name over 100 characters, a column property such as `user` with its column as the fix, a name that is not indexed) and `notIndexed` (code `property_not_indexed`: the name and the fix. A detected name gets "index it in project settings". A name the detected names leave out gets "Ratel has not seen the property yet", a near name if one exists, and no Settings link. Without the detected names, the refusal says only "not indexed") and `customAttributeRefusal` (`attributes['key']` of a key of the project's own in `WHERE`, `GROUP BY` or `HAVING`, read through an alias or a position: `property_not_indexed` with the fix "index it, then write `properties['key']`", or `attribute_is_property` when it is indexed; a select reads it with no index; a key no one can index, an instrumentation or a content key, is not refused). `"any"` is a check of the shape alone (an alert's columns at save, an old widget's chart): every name reads, and each run checks the project's names again |
| `domain/safe-keys.ts` | pure: `SAFE_ATTRIBUTE_KEYS`, the attribute keys that read with no content access |
| `domain/content-access.ts` | pure: `RqlContentAccess` and `refuseWithheldContent(select, properties, access)`, the one check of what a query may read of captured text (section "Content access"). `tests/content-access.test.ts` |
| `domain/window.ts`, `domain/compile.ts`, `domain/errors.ts` | the window rules; parse and check in one call; the error codes and `nearestName` (edit distance) |
| `domain/corrections.ts` | pure: the start of a fix that a hint of the catalog cannot say: the text of an error (no column has it), a name that an attribute or another table has, a time function of ClickHouse or Postgres as `time_bucket`, and the RQL form of a text that does not parse |
| `domain/guide.ts` | pure: `rqlGuide`, what a model needs before its first query in few tokens: the tables, columns, closed values and functions of the catalog, and what differs from SQL. The Project Agent gets it with `run_rql` and `query_monitoring`, one time in a run (`McpOperation.guide`) |
| `domain/describe.ts` | pure: the schema description (tables, columns, functions, operators, limits, rules, examples), and with the project's properties a `properties` part: the indexed names, apart the detected ones, and a note |
| `domain/editor.ts` | pure: what the console's RQL field offers, from the same catalog: `rqlEditorData` (tables, columns, functions, `RQL_KEYWORDS`, the operators of the description) and `rqlCompletions` (tables after FROM, the columns of the table in FROM, else of every table; nothing in a string or a comment, except the project's keys inside `properties['` (the indexed ones, then the detected ones marked `needsIndex: "always"`) and inside `attributes['` (the span attribute keys, a custom one that is not indexed marked `needsIndex: "filter"`); `attributes` and `properties` only on a table with that column; a key's `apply` writes it, closes the quote and the bracket, and turns a `"` or a curly quote into `'`). The project's names are an input of `rqlEditorData(properties, attributeKeys)`, not part of the catalog. `rqlKeysToIndex(text, properties)` gives the keys of a text that the compiler refuses until they are indexed (a detected property anywhere; a custom attribute in WHERE, GROUP BY or HAVING, also through an alias or a position): the console names them under the field; `key-suggest.test.ts` checks it against the compiler. The list opens without a key press after a space, a comma, `(` or an operator, never in a string or a comment. `rankRqlCompletions(text, found, usage)` orders each kind by the project's usage (decision `completion-ranking`): data first, then use together with the names of the text, then use; no history keeps the catalog order. `editor.test.ts` fails when it and the catalog or `describe_rql_schema` differ, and compiles every keyword; `completion-rank.test.ts` covers the score |
| `domain/usage.ts` | pure: `RqlCompletionUsage` (columns with data by table, properties with data, the uses and pairs of saved queries), `savedQueryUsage` over parsed queries, bounded (`MAX_NAMES_PER_QUERY`, `MAX_PAIRS`). `countRqlUsage(texts, project?)` in `compile.ts` parses the texts with the compiler's parser: a text that fails `passesGuard` is skipped, and the parse of all the texts takes at most `usageParseMs` and reads at most `usageParseChars` characters (the texts after that are skipped) |
| `ports/parser.ts`, `adapters/pgsql-ast-parser.ts` | the `RqlParser` port (asynchronous) and its one adapter. The library parses in a pool of `parseWorkers` (2) worker threads (`adapters/parse-pool.ts`, `adapters/parse-worker.ts`). The compile awaits the parse: the server's thread runs other work while a worker parses. A text that a worker does not read in `parseTimeoutMs` is a `syntax_error` (an answer that came in time still counts when the server's thread was held past the deadline), the worker is stopped, and the same text is refused at once for a minute, for every project. A spare worker takes the next parse. Each worker parses `RQL_WARMUP_TEXTS` (3 rounds) before it says it is ready: a grammar that never ran is 10 to 20 times slower on its first parse, and that cold parse sent valid short queries past the deadline on a loaded machine. The deadline counts only the time after ready. A query never fails because no worker is ready: the pool then parses the text in the server's process (`parseSqlInProcess`, after the guard), and the tree is the same (`tests/parse-start.test.ts`). `inProcessAstParser` is that parse alone, with no deadline and no budget: a test of what a query gives passes it (`SqlQueryDeps.parser`, the third argument of `compileRql`), so its answer never depends on a busy machine. The worker measures its own start. A parse waits at most `parseStartMs` (2 s) for a worker that starts; the worker is not stopped when it is late, and it takes the next parses once it is ready (it is stopped only after `parseStartGiveUpMs`, 60 s). A spare starts only once the first worker is ready. A failed start is tried again after `parseRestartFirstMs` (1 s), doubled on each failure in a row up to `parseRestartMaxMs` (30 s). The server starts the workers at boot (`startRqlParser` in `instrumentation-node.ts`, roles `all` and `api`), one after the other, and logs each event (`parser-log.ts`): `rql_parser_ready` (info), `rql_parser_slow_start`, `rql_parser_late` and `rql_parse_fallback` (warn, the last one at most once in 10 s with a count), `rql_parser_start_failed` (error). The pool and the reporter are on `globalThis`: Next loads the adapter once for the boot and once for the routes. Server only (Node `worker_threads`); `next.config.ts` keeps the package external, so the worker loads it from `node_modules`, and the image build checks it there (`scripts/check-rql-parser.mjs`) |
| `domain/parse-budget.ts`, `adapters/parse-pool.ts` | the parse time of each project. A parse waits for a free worker in the queue of its project, and the free workers take the waiting projects in turns: the project that had a worker least recently goes first. The queue holds `parseQueueMax` (64) parses, at most `parseQueuePerProject` (16) of one project, each for at most `parseQueueWaitMs` (2 s). A project has `parseBudgetMsPerMinute` (15 s) of parse time in the last minute: the time its parses spent in the parser, as the worker measures it, and the whole deadline for a parse that reached it. Over its budget, or with no place in the queue, a compile is refused at once with no parse: `rql_busy`, with `retryAfterMs` and a fix that says when to try again. The count is of one process: a deployment of several processes gives each its own budget (`tests/parse-bound.test.ts`, `tests/parse-budget.test.ts`) |
| `query.ts` | kind `sql` of the query object: fills `metricSeams.sql` on import (`sqlQueryRunner`), with the version check, the scope window, the project's properties (read with `loadStoredPropertyNames` only when the text names `properties` or `attributes`), and every error as a `QueryError` with its code and fix |
| `run.ts` | the entry point of a run: `runRql` with the defaults (the process's ClickHouse executor `clickHouseRqlExecutor`, the process gate, the places `rqlPlaces`, the organization of the project, the timeout of `RQL_LIMITS`), the `feature.rql.run` span and the `feature.rql.query_run` event |
| `domain/run.ts`, `domain/gate.ts` | the gate first, then limit + 1 rows, the cell and byte caps, the `truncated` mark, the values as JSON, and the run errors; the in-process cap of parallel queries per project (`createRqlGate`) and the places of the process, per organization and in turns (`createRqlPlaces`) |
| `ports/executor.ts` | the `RqlExecutor` port: the checked query, its columns and its limit in; rows out. `RqlSetupError` (RQL is not set up: a missing setting, a failed login or connection) and `RqlQueryError` (a refused query, by kind) |
| `adapters/clickhouse-executor.ts` | the ClickHouse adapter of the port (section "RQL on ClickHouse"): prints the checked query, cuts its cells in ClickHouse, runs it as the user of RQL with the project and its key, streams the rows and stops at the byte cap, aborts at the timeout. `openRqlClickHouse(settings)` logs in as that user |
| `clickhouse/` | the read side in ClickHouse: `migrations/` (the views of the database `rql`, their own journal `ratel_migrations_rql`), `access.ts` (the role, grants, row policies, profile and user of RQL, and `rqlProjectKey`), `migrate.ts` (`migrateRqlClickHouse`, run at boot after the telemetry migrations) |

## The SQL

- The window bounds are always `p1` and `p2`. The outer `LIMIT` is a parameter of its own: the
  runner prints `limit + 1` to see a cut.
- The output columns are `c1`, `c2`...; `columns` gives their RQL names and types in that order.
- A row table reads `rql.<table>` with the window on its time column joined to the query's `WHERE`
  by `and`. A window `by: "known"` applies to the table's `knownColumn` instead (`traces.known_at`,
  `scores.scored_at`), when it has one.
- The check turns `rate(c) * count(*)` (in either order) into `count_if(c)`: an exact integer, so a
  filter such as `>= 5` loses no group.
- `last(x)` is `arg_max(x, <timeColumn>)` and `first(x)` is `arg_min(x, <timeColumn>)`; a totals
  table (`sessions`, `users`) has no row time, so the check refuses them there with
  `arg_min`/`arg_max` as the fix.
- One subquery in FROM (`MAX_SUBQUERY_DEPTH`): its columns are the inner output columns by name, so
  each inner name must be a plain lowercase name. The inner select reads its table with the window
  and the page filter. It keeps its own LIMIT; `maxLimit` caps the outer result only. `first` and
  `last` are refused in the outer select (no row time).
- `lead(x [, n])` and `lag` take `n` from 1 to 100. They stand in the select or ORDER BY of a query
  that does not group; to filter or aggregate them, the agent computes them in a subquery in FROM.
- `each(list)`: every `each` of one list is one value. A page filter that names the list keeps
  only its values, for each of its clauses, as the metric form groups a filtered list. `sessions`
  and `users` read the trace rows in the window, grouped by `session_id` or `user_id` into the
  totals of the catalog; the query's clauses then apply to those totals.
- `properties['name']`: the name is a bound value, never a name of the SQL. Only on `traces`,
  `events` and `scores`, and only for a name the project indexes (`property_not_indexed`
  otherwise, with the name and the fix). `user`, `session`, `environment`, `model` and `service`
  are columns: `properties['user']` is `property_is_column`, with `user_id` as the fix. The bare map
  (`select properties`, `properties is null`) is refused, and `select *` leaves it out.
- `tasks` is a list, as `models`: the sorted ids of the tasks (Agent health workflows) the trace
  ran in. `contains(tasks, 'id')` filters, `each(tasks) as task` groups.

## Content access

RQL follows the content access of its caller, as the other read tools do
(`lib/mcp/operations/content-access.ts`). `compileRql` takes it as `content`, and the scope of
`runQuery` takes it for each query that can be RQL text (`SqlScope`). Both are required, so each path
says who reads. The check runs one time, after the parse and the types, on the whole checked tree.

| `content` | Who | Reads |
|---|---|---|
| `allowed` | a signed-in member (the console, MCP over OAuth); an API key with `content:read`, and the Project Agent, in a project with content reading on; an alert rule and an RQL dataset in such a project | every key |
| `withheld` | each other API key, the Project Agent and an alert rule in a project with content reading off | the safe keys and the indexed trace properties |

- With `withheld`, a key is refused unless it is one of these two:
  - A safe key: an exact name in `SAFE_ATTRIBUTE_KEYS` (`domain/safe-keys.ts`). By its convention, it
    holds a name, an id, a code, a number or a flag: `gen_ai.tool.name`, `error.type`,
    `service.version`. `describe_rql_schema` gives the list as `safeAttributeKeys`. A new key goes on the
    list only when its convention says that it never holds free text.
  - A trace property that the project indexed: `properties['app.plan']`, and `attributes['app.plan']` of
    the same name. An organization admin decides what is indexed. The page filter reads the indexed names
    only, for each caller. A check with no project (the save of an alert) knows no indexed name, so an own
    key there reads as `properties['app.plan']`.
- `withheld_in_rql` is `withheld` for RQL text. The other kinds of query run with it: the Project Agent
  has it in a project with content reading off. `synthesis/metrics/content-access.ts` has their rule for
  `withheld`.
- The whole object (`select attributes`, `select *` from `events`, `attributes is null`) can hold
  captured text, so it reads only with `allowed`.
- `get_span` is stricter for a caller with no content access: it gives no attribute.
- The rule is the same in each clause: `SELECT`, `WHERE`, `GROUP BY`, `HAVING`, `ORDER BY`, a
  function, a window and a subquery.
- A refusal has the code `no_content_access`. It names the key and what to do: read a safe key, index
  the key, or get content access. It is never a null value.
  MCP gives it as `forbidden`.

An alert rule reads the setting of the project at each evaluation. The person or the key that saves a
rule needs the access for its text.

## What the `rql` views must expose

The views of the database `rql` (`clickhouse/migrations/0001_rql_views.sql`) expose these
columns, with these names; the row policies of the user of RQL keep one project per query. The
names in parentheses are the source columns of the trace data.
The storage column `end_user_id` is `user_id` in each view: RQL has one name for the end user.
`user_id` is the raw end-user id, as `trace_events` stores it: no hash, and no map to a person of
the console.
An RQL query that names `end_user_id` is refused, and the fix suggests `user_id`.
`rql.events`, `rql.traces`, `rql.scores` and `rql.prompts` have the catalog columns in the catalog order.
`rql.sessions` and `rql.users` have the trace columns that the totals of the catalog read.

| View | Columns |
|---|---|
| `rql.events` (`spans`) | `trace_id`, `span_id`, `parent_span_id`, `name`, `type` (`span_class`: `llm_call` to `llm_call`, `tool` to `tool_call`, `ratel_search` to `search`; another class with `operation_name` `invoke_agent` or `create_agent` to `agent_run`; each other span to `other`), `status` (`status_code`: 0 `unset`, 1 `ok`, 2 `error`), `started_at`, `ended_at`, `duration_ms`, `service_name`, `operation` (`operation_name`), `provider` (`provider_name`), `model`, `input_tokens`, `output_tokens`, `cached_tokens`, `reasoning_tokens`, `cost_usd`, `agent` (`agent_key`), `caller_agent` (`caller_agent_key`), `mcp_server`, `experiment_name`, `experiment_arm`, `session_id`, `user_id` (`end_user_id`), `attributes`, `properties` (`otel_spans.properties`, `{}` when null: the span's value, else an ancestor's, else its resource's), `tools` and `tasks` (of the trace), `cache_write_tokens` and `finish_reason` (of the model call in `events` with the same `trace_id` and `span_id`, on `llm_call` spans; migration `0123`) |
| `rql.traces` (`traces`) | `trace_id`, `started_at`, `duration_ms`, `has_error`, `root_error`, `input_tokens`, `output_tokens`, `cost_usd`, `models`, `tools`, `agents`, `mcp_servers`, `service_name`, `environment`, `geo_country`, `session_id`, `user_id` (`end_user_id`), `known_at` (`updated_at`), `properties`, `tasks`, `tool_calls`, `llm_calls`, `first_input_tokens`, `idle_ms`, `max_gap_ms`, `finish_reason` (migration `0121`), `ttft_ms` (migration `0122`) |
| `rql.scores` (`scores` with `scorers` and `traces`) | `scorer_id` (text), `scorer` (`trace_scorers.name`), `scorer_kind` (`trace_scorers.kind`), `trace_id`, `value`, `passed`, `confidence`, `scored_at`, `trace_started_at`, and from the trace: `session_id`, `user_id` (`end_user_id`), `service_name`, `environment`, `models`, `tools`, `agents`, `mcp_servers`, `trace_has_error`, `trace_input_tokens`, `trace_output_tokens`, `trace_cost_usd` (null when the trace is gone), `properties` (the trace's; `{}` when the trace is gone), `tasks` (the trace's; empty when the trace is gone) |
| `rql.sessions` (trace rows with a `session_id`) | `trace_id`, `session_id`, `user_id` (`end_user_id`), `started_at`, `duration_ms`, `has_error`, `input_tokens`, `output_tokens`, `cost_usd` |
| `rql.users` (trace rows with an `end_user_id`) | the columns of `rql.sessions` |
| `rql.prompts` (`event_metrics` with `events`) | `occurred_at` (`event_time`), `provider`, `model`, `input_tokens`, `output_tokens`, `context_tokens` (the sum of the five sources), `skills_tokens`, `tools_tokens`, `history_tokens`, `memory_tokens`, `user_input_tokens` (`tokens_by_category`, 0 for a missing key), `cost_usd`, `latency_ms` |
| `rql.tool_calls` (ClickHouse `tool_calls`: `invoke_end`/`invoke_error` with a `tool_id`; migration `0123`) | `tool` (`tool_id`), `status` (`ok`/`error`), `duration_ms` (`took_ms`), `occurred_at` (`occurred_at`, else `received_at`), `known_at` (`received_at`), `source` (`sdk` for `ingest_source = 'runtime'`, else `otlp`), `trace_id`, `span_id`, `mcp_server` (`server`), `session_id`, `user_id` (`end_user_id`), `environment` |

## The run

`adapters/clickhouse-executor.ts` prints the checked query with `limit + 1` rows, wraps it in
`cutCellsClickHouseSql` (the database cuts each text, list and map cell to `maxCellChars` + 1
characters before it sends it), and runs it as the user of RQL with the project and its key. It
streams the rows and stops reading once they pass `RQL_LIMITS.maxResultBytes` (the runner then
marks the result truncated), and aborts at the timeout. Without `CLICKHOUSE_URL` or
`CLICKHOUSE_RQL_PASSWORD` every run is `rql_unavailable`, and the message names
`CLICKHOUSE_RQL_PASSWORD` (`docker-compose.yml` sets it).

So the walls are:

- The database (section "RQL on ClickHouse"): the user of RQL reads the views of `rql` and the
  tables they read, one project per query, read-only, with `max_execution_time`.
- The timeout `RQL_LIMITS.timeoutMs`: a slow query is `rql_timeout`.
- The gates: one per path of a project, in one process. The console (the metric widgets of a
  dashboard, Explore, an alert preview, `get_dashboard` and `query_monitoring`) takes `rqlConsoleGate`
  (`RQL_LIMITS.parallelConsoleQueriesPerProject`, 4 queries of one project at a time). An agent's
  `run_rql` (`scope.purpose: "agent"`) takes `rqlAgentGate` (`RQL_LIMITS.parallelQueriesPerProject`,
  2). Kind `sql` takes the place before the compile, so a busy project costs no parse, and
  waits for it up to `RQL_LIMITS.gateWaitMs` (5 s), in order: a dashboard of more queries than
  the cap waits. None free in that time is `rql_busy`, and never reaches the database. An alert rule
  read by the evaluator (`scope.purpose: "alert"`) takes `rqlAlertGate`
  (`RQL_LIMITS.parallelAlertQueriesPerProject`, one query per project) and
  `RQL_LIMITS.alertTimeoutMs` (2 s) instead. A preview of the alert form stays on the console gate.
- The places of the process (`rqlPlaces` of `run.ts`, `createRqlPlaces` of `domain/gate.ts`): the
  process runs `RQL_PARALLEL_QUERIES` (8) queries at a time for all organizations, and a run takes
  a place before its query and holds it to its end. One organization holds
  `RQL_LIMITS.parallelQueriesPerOrganization` (6) places at most on all its projects, for the console
  and `run_rql` together, and `parallelAlertQueriesPerOrganization` (1) more for its alert rules:
  `RQL_PLACES_PER_ORGANIZATION` (7), fewer than the places (`run.ts` refuses to load otherwise), so
  at least one place stays for the other organizations. A free place goes to the waiting
  organization that holds the fewest places, then to the one served longest ago, and in one
  organization to the project that holds the fewest. A run that waits `RQL_LIMITS.poolWaitMs` (5 s)
  for a place is `rql_busy` (`tests/pool-places.test.ts`, `tests/gate.test.ts`). The organization
  of a project is read from the project once and kept (`RqlRunDeps.organizationOf`).

`rows` are arrays in the order of `columns` (not records: the RQL names can repeat). An integer
or a number is a JS number (ClickHouse gives a 64-bit integer as a string), a timestamp is an
ISO string. A boolean is true or false (ClickHouse gives a comparison as 0 or 1).
A cell over `RQL_LIMITS.maxCellChars` (2000) is cut to that length: a text keeps its
start, and a list or `attributes` becomes the start of its JSON, a text. The rows stop before
their JSON passes `RQL_LIMITS.maxResultBytes` (1 MB). `truncated` is true when a cap of Ratel cut
the result: the query had more rows than the default limit or `maxLimit` (also a LIMIT of
`maxLimit` or more), a cell was cut, or the rows stopped at the byte cap. Rows past the query's own
LIMIT under `maxLimit` are no cut.

| Code | When |
|---|---|
| `rql_busy` | the project already runs its parallel maximum, or no place came free for its organization in `poolWaitMs`. The compile gives it too: the project used its parse time of the minute, or the parse queue had no place (`retryAfterMs`) |
| `rql_timeout` | the query ran past the timeout, or ClickHouse stopped it (`TIMEOUT_EXCEEDED`) |
| `rql_permission_denied` | the query read outside what the user of RQL may (`ACCESS_DENIED`) |
| `rql_read_only` | the query tried to write (`READONLY`) |
| `rql_unavailable` | `CLICKHOUSE_RQL_PASSWORD` (or `CLICKHOUSE_URL`) is not set, or the user of RQL could not log in or connect |
| `rql_query_failed` | any other database error, with its message |

A compile refusal of `properties['name']` for a name that is not indexed has the code
`property_not_indexed` and the name in `property`: a widget shows "Property is not indexed" with
the link to the property in project settings, and `run_rql` gives the code as `reason`.

The span and the event carry the project, the table, the column and row counts, `truncated`,
the duration and the outcome code. Never the query text or a literal.

The RQL integration tests seed the trace data in the ClickHouse of the test process (the seed
helpers of `platform/clickhouse/seed/test-support.ts`, or the app's own writers) and run the
queries with `createProcessRqlClickHouse()` of `tests/clickhouse-support.ts`: the views and a user
of RQL of their own over that database. `createRqlTestClickHouse()` makes a database of its own.

## RQL on ClickHouse

The checked query runs through `adapters/clickhouse-executor.ts`: the printer of
`domain/dialect/clickhouse.ts` reads the views of the database `rql`
(`clickhouse/migrations/0001_rql_views.sql`, each telemetry table read with `FINAL`). A view joins
nothing. A column of another table (`tools`,
`tasks`, `cache_write_tokens` and `finish_reason` of `events`; `tasks` of `traces`; the scorer
and trace columns of `scores`) comes from a lookup view (`lookup_*`), and the printer joins it
only when the query names one of its columns (`CLICKHOUSE_LOOKUPS`).

The database is the second wall, after the compiler (`clickhouse/access.ts`, ADR-0025 decision 6). With `CLICKHOUSE_RQL_PASSWORD` set, each migrate creates or updates:

- the role `<user>_reader`: SELECT on the database `rql` and on the seven telemetry tables it
  reads, nothing else (not `logs`, not the journals, not `system.query_log`);
- the row policy `<user>_project` on each of those tables: a row is seen when its `project_id` is
  the setting `SQL_rql_project_id` and `SQL_rql_project_key` is the key of that project. A query
  without the setting fails (`UNKNOWN_SETTING`). The key stops a query that writes another project
  in its own `SETTINGS` clause, which a read-only user that may change a setting could do: the
  key is a hash of a secret and the project, and the secret (from the password) is in the policy,
  which the user cannot read, and in the executor;
- the profile `<user>_profile`: `readonly = 1`, `max_execution_time` (`RQL_LIMITS.timeoutMs`),
  `max_result_bytes`, and `CLICKHOUSE_RQL_SETTINGS`; only the two settings above can change;
- the user (`CLICKHOUSE_RQL_USER`, `ratel_rql`) with that password and that role alone.

The user of `CLICKHOUSE_USER` needs access management to create them (`CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT`
in the compose overlay and in CI). Without `CLICKHOUSE_RQL_PASSWORD` the views are made, the user
is not, and every RQL query is `rql_unavailable`.

ClickHouse prints the text of a row policy in some errors (for example `UNKNOWN_SETTING`), and
that text holds the secret of the keys. So no ClickHouse error leaves RQL as the server wrote it:
the executor and the migrate of the access clean its message of the password, the secret and the
key of the project (`cleanClickHouseError` in `clickhouse/access.ts`, which also cuts a secret cut
off in the text), and the cleaned error, never the original, is the cause of what they throw.
`tests/clickhouse-error-secret.integration.test.ts` makes the server fail on a project's query
(no project setting, a syntax error, a missing column, a refused setting) and finds no part of a
secret in the executor's error or the answer of `run_rql`.

`tests/clickhouse-isolation.integration.test.ts` proves the wall on the database alone (no setting,
another project, a forged `SETTINGS`, a write, another setting, another table), runs every column
of every table, and checks the lookups. `tests/executor-conformance.integration.test.ts` runs the
executor's cases: rows, the limit, the cell and byte caps, isolation, the timeout and the login.

## Kind `sql` of the query object

`{ "version": 1, "kind": "sql", "text": "<RQL>", "rqlVersion": 1 }` runs through `runQuery` once
something imports `synthesis/rql/query`. The text is compiled at every run, so a
saved query is checked again at load: a version newer than `RQL_VERSION` is `rql_version`, an older
one is compiled with today's RQL and, when it no longer compiles, the compile error says so. The
content access of the query is the scope's (`content`). The window of the query is the scope's (`since`, `until`, and `by: "known"` for an alert rule), up to
`consoleMaxWindowDays` (372); `run_rql` gives `scope.purpose: "agent"` and keeps `maxWindowDays` (30),
with `agentWindowToleranceMinutes` (10) for the time between the plan of the agent and its call: the query
reads that window whole. The filter of the scope (the page filter of a
dashboard or of Explore) goes to the compiler as `filter`: it keeps the rows whose trace matches, as
the metric form does. On `traces` each part is a condition on its own columns; on `events`,
`scores`, `sessions` and `users` it is `trace_id in (select trace_id from rql.traces where ...)`, so
every part (models, tools, services, environments, agents, MCP servers, status, minimum cost,
minimum tokens and the `and` clauses) applies on every table and no part is left out. `prompts`
has no trace: the filter keeps all of its rows. On `sessions`
and `users` it narrows the trace rows before their totals. Each value is a bound parameter. Alert
rules give no filter.
Every metric widget holds the kind (`views/dashboards`: drawn as a line, a bar, a number or a
table, as its rows allow), with the form's selection when the form wrote the text, and so do
dashboard documents and Explore. An alert rule holds it when the
text gives one row with one number (`oneRow` and the column type, checked at save and at each run;
`views/alerts`). `query_monitoring` refuses it as one of several panels.
`query_monitoring` runs a lone query of the kind, and the MCP tool `run_rql` runs its RQL text as
this kind; `describe_rql_schema` gives `describeRqlSchema()` (`lib/mcp/README.md`, RQL through MCP).

The result of the kind also has `shape` (`domain/result-shape.ts`), for the tables of the console.
MCP leaves it out (`run_rql`, `query_monitoring`, `get_dashboard`). It holds positions and names
only. The records behind the rows are a second read, outside RQL, by the readers of the Traces lists
(`views/traces/records-route.ts`): it names the project of the member's session, never one of the
request.

## Limits of the parser

`pgsql-ast-parser` reads a quote, a backslash, `--`, a nested `/*` and a non-ASCII character in a
block comment otherwise than standard SQL. The SQL is printed again, so this changes no safety: the
compiler refuses such a query. Line comments, and any text in a literal, are read correctly.

The parse time of the library grows faster than the text for some shapes. Each text up to the
4000 character cap has `parseTimeoutMs` (250 ms) in its worker. The server's thread does not wait
for the parse, the parse time of each project is bounded per minute, and no stored text reaches
the parser without the guard and the deadline. A dashboard's widgets parse side by side on the
workers of the pool, and the budget of the project stops the rest. When no worker is ready (at
boot, or after a failed start), a text is parsed in the server's process, with no deadline: the
guard bounds that parse, and `countRqlUsage` parses no text there.

The library has no number with an exponent, with `_` between digits or with a base (`0x`, `0o`,
`0b`): it reads the letters after the digits as a name, and a name after a select item is its
alias. The guard refuses such a number (`invalid_literal`), so a number of RQL has digits and at
most one point: `1000`, `1.5`, `.25`.

`tests/fuzz.test.ts` compiles 3,000 generated queries from a fixed seed: queries written from the
catalog, and the same with tokens deleted, repeated, swapped and inserted and with long runs of one
token up to the length cap. Each case has a project of its own, so the cases share no parse budget.
The clock of the test stands still, so a case gives the same result on a slow machine. Each compile
must not throw, must parse a text that passes the guard once, in a worker with the deadline
`parseTimeoutMs`, must refuse with a known code, a message and a fix, and must print SQL that reads
only the `rql` views and calls only the functions of the compiler.

## Later

- Lists of `sessions` and `users` (their models, tools, agents) are not totals yet.
- `sessions` and `users` have no `properties`: a session's traces can hold different values. Read
  them on `traces` and group by `session_id` or `user_id` there.
- With `SELECT DISTINCT`, an `ORDER BY` on a value that is not selected is a database error, not
  a compile error.
