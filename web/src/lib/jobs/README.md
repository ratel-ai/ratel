# `lib/jobs` (L1)

The background machinery: a durable queue in the `jobs` table, a runner, and the drain that runs
every minute. It knows the registry port and nothing else: each module contributes its job
handlers and drain steps through its own `register.ts`, collected by `lib/composition/registry.ts`.

| Path | Holds |
|---|---|
| `schema.ts`, `queries.ts` | the `jobs` table with its coalescing indexes (one queued job of a kind per project; `draft_fix` one pending job per fix, `payload->>'fixId'`); enqueue, claim (`FOR UPDATE SKIP LOCKED`, fair across projects: a per-project running cap, `JOBS_RUNNING_PER_PROJECT`, default 1, and the projects a drain just served last), mark, reap, poll (`getJobForProject` answers `GET /api/v1/jobs/[id]` for a project key) |
| `project-context.ts` | `inProjectLogContext`: the jobs that call models (labelling, topics, intents, match quality, fix drafts, What-if, task simulations, agent runs) run in their project's log context and as one agent run each (`jobAsk`: the kind, the project and the payload). Each module's `register.ts` wraps its own |
| `policy.ts` | each kind's claim tier (work someone waits on, fresh data, sweeps) and expected run time |
| `kinds.ts` | `RUN_IMPORT_JOB`, the kind the worker's import lane takes: the analysis lane and the cron drain take every other kind, and a running import does not count against its project's cap |
| `runner.ts` | `drainJobs`: claim, run the kind's handler, record the outcome and a `job_finished` line (`job_over_budget` past the kind's budget); one poisoned job never stalls the queue. Each job runs in `withProjectWrites` (`platform/db/project-writes.ts`): its transactions take the project row first |
| `store.ts` | `drainProjectJobs`: the runner wired to the database and the registered handlers, after reaping zombies |
| `observability.ts` | typed background events and exception reports through the telemetry shim |
| `route-helpers.ts` | `enqueueForProjectId` and `scheduleProjectDrain`: enqueue, then drain after the HTTP response with Next's `after()`. `scheduleProjectDrains`: the same for work that comes in rounds (a drain takes only the jobs queued before it started): up to N drains one after the other, stopping at the first that found nothing; the sample project of a new workspace uses it, so its first reading is there seconds after the seed |
| `role.ts` | `APP_ROLE`: `all` (the default) also drains after a response; `api` only queues; `worker` runs the job loop; `ingest` only queues ingest batches and never migrates; `persist` runs only the ingest lane (ADR-0009). `persistsIngestAfterResponse` and `runsIngestLane` say who persists ingest batches `consumesKafkaIngest`: with `INGEST_QUEUE=kafka`, `all` and `worker` also store what a gateway put on Kafka (ADR-0010) |
| `boot-plan.ts` | what a process does at boot, from `APP_ROLE` and `RATEL_CRON`: whether it migrates, and who runs its tick |
| `drain.ts` | one cron tick: `before` steps, the drain, `after` steps (retention-only ones run when `retention.ts` says retention is on); the `cron_drain_completed` heartbeat with the per-area `*Errors` lists. A failing step logs `drain step failed` as a warning with its name and `consecutive_failures`; from its second tick in a row it is an error and goes to the exception tracker (`system:cron`), each tick until it works again (the count is per process). A step marked `retryOnTransient` (the ClickHouse steps) runs once more 2 s after a short-lived connection failure (`platform/transient-error.ts`), logged as `drain step retried` |
| `retention.ts` | whether this install deletes old data: `DATA_RETENTION_ENABLED` when set, else on for a new open-source install and off for one that had data before retention became the default (`install_defaults`, migration 0126), and off in the other editions; the console's note says which and why |
| `background-drain.ts` | `GET /api/cron/drain` (the background drain): closed without `CRON_SECRET`, 202 at once, the tick after the response, one at a time per process (`drain_skipped_busy`) under the `CRON_DRAIN_TIMEOUT_MS` watchdog (`drain_timed_out` frees the slot); an API-only process answers 202 and runs nothing |
| `drain-observer.ts` | the drain's outcome in the logs for the deployment's Datadog drain monitors: `drain_started`, `drain_completed` with the age of the oldest queued job of tier 0 or 1 (`readOldestQueuedJobAgeMs`; tier 2 sweeps wait on purpose), `job_queue_lagging` past 10 minutes, `drain_failed`; the cron route and the worker's sweep both report through it. The worker's sweep also has a watchdog (`timedDrain`): `drain_progress` after each finished job, `drain_timed_out` after `CRON_DRAIN_TIMEOUT_MS` (10 minutes by default, `0` turns it off) with no finished job, and `drain_skipped_hung` while two sweeps are unsettled, so a hung sweep never stops the analysis lane |
| `scheduler.ts` | the in-process timer an all-in-one process runs the tick with (`RATEL_CRON=inprocess`, the OSS default); Cloud uses an external caller |
| `worker.ts` | the worker's loop: one step at a time, the tick every 60 s, a drain otherwise, a 3 s wait when nothing is queued; plus the registrations' lanes (`Registration.workerLanes`, the ingest queue's persist lane), `concurrency` copies each; `analysis: false` runs only those. A lane names the roles that run it (`WorkerLane.roles`; absent: `worker` and `persist`) |
| `worker-start.ts` | the loop wired to `drainProjectJobs` (an analysis lane and an import lane), the registrations' lanes and `runDrainTick` (observed, `workerTick`), started once per process (`lanesOnly` for `APP_ROLE=persist`; `startAllInOneLanes` for `APP_ROLE=all`, which runs only the lanes that name `all`); once a day `reportTopQueries` logs the database's most expensive statements as `db_top_query` and resets the counts; on SIGTERM it finishes the step in flight, flushes the self-telemetry when that is on, then exits What runs `beside` the loop (the Kafka consumer) is stopped with it, before that flush |

## Roles

One image, five roles ([ADR-0005](../../../../docs/adr/0005-background-worker.md); `ingest` and `persist` serve the ingest queue, [ADR-0009](../../../../docs/adr/0009-queued-ingest.md)):

| `APP_ROLE` | After a response | Minute tick | `GET /api/cron/drain` | Migrates |
|---|---|---|---|---|
| `all` (default; `pnpm dev`, one container) | drains; also runs the lanes that name `all` | `scheduler.ts`, or the caller with `RATEL_CRON=external` | runs a tick | yes |
| `api` (`web` in `docker-compose.yml`) | only queues | none | 202, skipped | yes |
| `worker` | serves no traffic | `worker.ts` | runs a tick | never |
| `ingest` | only queues | none | 202, skipped | never |
| `persist` | serves no traffic; runs the ingest lane | none | 202, skipped | never |

With `INGEST_QUEUE=kafka` ([ADR-0010](../../../../docs/adr/0010-kafka-ingest.md)) the `worker` process, or
the single `all` process, also stores what a gateway put on Kafka, in its own loop next to the jobs'
(`lib/ingest/queue`, started by `instrumentation.node.ts`). The consumer only enqueues jobs; the loop or
the minute tick runs them. It does not touch the ingest lane of ADR-0009.

Every path meets in `drainProjectJobs`, and the atomic claim keeps two processes from picking
the same job. The worker needs `NEXT_MANUAL_SIG_HANDLE=true` to stop cleanly: without it Next
exits on SIGTERM before the step in flight finishes. A job cut short stays `running` until the
reaper fails it (`STALE_JOB_MS`, ten minutes), and holds its project's other jobs until then. The
same goes for an `all` process that reads Kafka: with `NEXT_MANUAL_SIG_HANDLE=true` it
finishes and acknowledges the message in hand; without it, Next may exit first and the message is
delivered again.
