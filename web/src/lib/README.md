# `web/src/lib`

The core of the platform application, in layers. A file imports its own layer or a lower one,
never a higher one; nothing here imports the UI (`@/components`, `@/app`) outside tests.
`pnpm check:layers` enforces it ([ADR-0004](../../../docs/adr/0004-layered-core-and-module-ownership.md)).

| Level | Folder | Holds |
|---|---|---|
| L0 | `contracts/` | the ports: session, entitlements, telemetry, embedding-provider, registry |
| L0 | `adapters/oss/` | one open-source implementation per port |
| L0 | `composition/` | `ports.ts` assembles the ports and imports no module; `registry.ts` collects every module's `register.ts` and is the one root allowed to import any layer |
| L1 | `platform/` | db client and migrator, logger, request log, rate limit, http, otel, environment |
| L1 | `jobs/` | runner, store, drain, scheduler |
| L2 | `ingest/`, `catalog/` | OTLP and runtime-event ingest, catalogs; the catalog contract and skills |
| L3 | `ledger/` | turns, steps, the closed-turn reader |
| L4 | `readings/` | intent engine, intent graph, topics, signals, workflows, self-corrections, tool explorer, decisions |
| L5 | `synthesis/` | match quality, quality, experiments, playground, traces, tool crafter, the RQL compiler and runner |
| L6 | `views/`, `console/` | the page read models (Agent health, Tasks, Fixes, Intents, the Traces turn page) and the improvement loop beside them (lineage, a fix's experiments and shipments, the eval gate and its `simulate_fix_eval` job, fix drafts and their `draft_fix` job, the task loop (live task scores and eval sets, `score_tasks` and `refresh_task_eval_set`) over the scorer core, with their tables); scope, navigation, settings, projects, onboarding, seeds, the popover placement the date-range control uses (`console/popover-position.ts`) |
| L7 | `mcp/` | the MCP server behind `POST /api/mcp`: auth, dispatch, the operations, and the connect page's snippets (`mcp/connect/`); its files are listed in `mcp/README.md` |
| L7 | `agents/` | the Project Agent and the User Agent: their model config, toolset, runs and threads (ADR-0016); beside `mcp/`, so each may import the other |

Each module owns its `schema.ts` (tables), `queries.ts` and `register.ts` (job handlers and drain
steps). `platform/db` holds no table; it composes the fragments.

`scripts/layers-allow.json` is the ratchet for tolerated violations. It is empty now, and it only
shrinks: a stale entry fails the check.

In `jobs/`, job kinds are open strings: the runner, the store (handlers from the registry), the
drain (steps from the registry), the observability seam (telemetry port) and the scheduler.
`platform/entitlements.ts` exports `checkEventQuota`: the counting edition resets elapsed event
usage and compares it with `monthlyEventLimit` behind the entitlements port, not in the ingest
route. `incrementEventUsage` counts an event.

In `ledger/`: `constants.ts` (`TURN_EVENT_TYPES` has one source, the ingest kick; the imported
source ids are an exact set, and an importer registers its own through the imported-runs port),
`hash.ts` (`queryKey` inlined from the match-quality labels), `turns/queries.ts` and
`turns/build-job.ts` (no feature-flag gate; the run-trigger vocabulary lives in
`run-trigger.ts`; the two seams into the signal runs, `enqueueReading` and `onBacklogDrained`,
are set by the readings' registration instead of imported from L4) and `closed-turns.ts` (the
reader half of the signals ledger; the analysis-context loaders read L4 tables and live with the
readings). `readings/trace-signals/workflows/decide-queries.ts` is a workflow concern and lives
with the readings.

In `readings/`, each reading has its schema fragment and its `register.ts`. `tool-explorer/job.ts`
has no flag gates; the crafter enqueue is the `exploreSeams.enqueueCraft` seam the crafter's
registration fills, so L4 never imports L5. `query-intents/queries.ts` holds the query-intents
queries; `intent-graph/queries.ts` leaves out the Boost panel block, which reads the L5 quality
selections and lives with match quality, and holds the fold enqueue and the unfolded-projects
read; in `intent-graph/fold-job.ts` the shadow replay over the tool catalog is the
`foldSeams.loadShadow` seam the match-quality registration fills, so the fold never imports
match quality; `intent-engine/names-job.ts` takes `DEFAULT_LABEL_MODEL` from
`readings/model-defaults.ts`, shared with the topic and workflow label jobs; `decisions/engine.ts`
makes OpenAI the one decision engine here. `intent-graph/event-types.test.ts` reads the
ingest schema fragment and its migration. The Intents page read models
(`breakdown*`, `asks-tree`, `v2`) are `views/intents`; `setup`, `boost-view`, `ranking` and the Boost
reads are `views/adaptive-ranking`; the view helpers are `views/intents/adaptive-view.ts`.

`views/` (L6) holds the read models of the Agent health, Tasks, Fixes and Intents pages and of
the Traces turn page (`views/traces`, an L6 view because it reads the L5 trace summaries); its
files and the three seams the tool crafter, match quality and
the tool explorer fill are listed in `views/README.md`. `console/scope/project-scope.ts` is the
one project scope the pages and API routes use (the session's organization; a 404 otherwise),
and `platform/track-client.ts` is the client-side analytics no-op.

The Agent health reading (`readings/trace-signals/`) adds the shared helpers cut down from
L5 modules: `readings/stats.ts` (the Wilson interval and the confident-score ratio from the
quality metrics), `readings/decisions/judge.ts` and `openai-judge.ts` (the judge contract and
the one engine, from match quality; the sampling and verdict application land with it),
`readings/match-quality/sweep.ts` (the project rotation, run trigger inlined) and, in L2,
`ingest/runtime-catalog/inventory.ts` (the corpus fingerprint and the tool corpus, with the
two searchable-text resolvers inlined; recording fingerprints stays with quality). The two
schema fragments `trace-signals/schema.ts` and `topics/schema.ts` are written by hand. Each
reading's `README.md` lists its files.
