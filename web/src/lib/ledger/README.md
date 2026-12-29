# `lib/ledger` (L3)

The turn ledger: raw runtime events (`trace_events`, from L2 ingest) folded into durable
*turns* (one user ask and everything the agent did in answer) and their *steps* (each search
or invocation). Every reading above (the intent engine, signals, topics) works from closed
turns, never from raw events, so a 90-day window survives the 30-day event prune.

| Path | Holds |
|---|---|
| `schema.ts` | `trace_turns`, `trace_turn_steps`; the build cursor is `projects.trace_turns_built_through` |
| `types.ts`, `constants.ts` | the turn and step shapes; the boundary thresholds (`TRACE_TURNS_*` env), `TURN_EVENT_TYPES` re-exported from the ingest kick |
| `hash.ts` | salted hashes of a query and an end user; the ledger stores neither in the clear (`TRACE_SIGNALS_HASH_SALT`) |
| `same-ask.ts` | whether two searches ask for the same thing: the retry, detour and first-try rules |
| `turns/` | the pure pipeline (`normalize` → `segment` → `attribute` → `aggregate`, driven by `build-turn`), its queries, and `build-job`; test data: `real-fixtures.ts` (recorded OTLP exports) and `tool-count-fixtures.ts` (the trace shapes the tool-count tests ingest) |
| `turns/sources.ts` | the source of each turn: `agent_key` and `mcp_server` of its root spans (ClickHouse `spans`), filled when the build writes a page. `turns/backfill-sources.ts`: the `backfill_turn_sources` job fills older turns in small batches, once per project |
| `closed-turns.ts`, `turn-pages.ts` | the reader the readings use: closed turns paged by `(ended_at, id)` with their steps, under a time budget |
| `run-trigger.ts` | why a signal run was asked for; a queued build may carry such a request |
| `register.ts` | the `build_trace_turns` job and the `trace_turns_build_enqueue` before-step |
| `imported-runs.ts` | the core's `importedRuns` service, lent to the edition at startup: stores imported runs through OTLP ingest (with their trace property keys), asks for a reading, queues a job, and takes the importer's source ids into `constants.ts`'s exact set |

Three kicks start a build: the traces and events routes after a stored batch (then a
post-response drain), the drain's before-step for projects with unbuilt events or idle open
turns, and a reading request (`BuildJobRequest.reading`) that the health page's "read now"
will carry. A turn closes when the next
one starts, on a gap or cap, or when its session has been quiet for 30 minutes. The idle
clock is receipt time, not the event's own time, so right after a seed or a backfill about
half the turns stay open until that window passes (`TRACE_TURNS_IDLE_CLOSE_MS` shortens it).

**One run is one turn.** A trace with a run (an `agent_run` row) makes one turn, in the session of its run. The rows of a trace can name different sessions, as the root that
names it often arrives last, so `turns/run-traces.ts` puts every event of the trace in the run's
session before the segmenter groups them, and the build loads the turns of the page's traces in any
session (`loadRunTraceTurns`). A turn moves when ingest finds the session later
(`ingest/otlp/run-sessions.ts`). Turns built before this rule are not rebuilt.

An agent can send the Ratel SDK's events and OpenTelemetry for the same run. The SDK's calls make the
run's turn, so the run makes none of its own: the build asks ClickHouse which runs have SDK calls
(`findSdkRunTraces`) by the trace id on the calls, or, for a call with no trace id, by its session and
its time inside the run. When the calls arrive after the run, its turn is deleted. A run with no tool
call has only its `agent_run` row and keeps its own turn. Ingest therefore keeps `agent_run` rows in
the SDK's facts era. Rows that ingest dropped before this rule are not restored.

**Seams the trace-signals reading fills.** `build-job.ts` exports `ledgerSeams`: `enqueueReading`
(the signal run a request asked for), `onBacklogDrained` (the first-reading enqueue once
the ledger has enough closed turns) and `onBacklogProgress` (a first reading from the last
week while an older backlog still builds). `readings/trace-signals/register.ts` sets them when the
registry loads; the ledger never imports L4. Owned files and why are listed in `lib/README.md`.

**Reads of the trace data.** The trace events, spans and logs are read from ClickHouse
(`turns/clickhouse-reads.ts`, `closed-turns.ts`): the event page, its hits, the unbuilt count, the
due projects, `hasEventsSince`, `hasModelCallsSince` and `hasRunSpansSince`. The turns, steps and the build cursor stay
in Postgres. The page horizon is the same: an event writer takes `lock table trace_event_commits in row
exclusive mode` in its Postgres transaction and stamps `received_at` from the Postgres clock, so the
oldest open writer still holds back the page. `turns/sources.ts` reads the event traces and spans
from ClickHouse, the trace reanalysis (`turns/trace-reanalysis.ts`) reads the stored spans there,
and `trace_tasks` are built from the ClickHouse events. The agent-run backfill (it walked the spans
in Postgres) is gone with the Postgres trace tables (RTL-2281).
