/**
 * RTL-13 load test: many concurrent ingest transactions of one project while turn builds run, then
 * a count of the runs that got no turn. Synthetic data only.
 *
 *   DATABASE_URL=postgres://ratel@localhost:5432/ratel \
 *     pnpm --filter @ratel/platform load-test:turn-build
 *
 *   --runs <n>       runs to send, one ingest transaction each (default 10000)
 *   --senders <n>    concurrent ingest senders (default 32)
 *   --builders <n>   builds that run in a loop while the senders send (default 2)
 *   --tools <n>      distinct tools: fewer tools, more waits on the same counter rows (default 4)
 *   --out <file>     where the JSON summary goes (default: none)
 *
 * A run is one session: a search, then the start and the end of the call of a tool it found,
 * stored by `insertTraceEvents`, the write path of the runtime-events route. The builds call
 * `buildProjectTraceTurns` with its production queries; only the follow-up enqueue and the
 * telemetry are stubbed. When the senders are done, builds run until one reads
 * nothing. Refuses a database that is not on this machine: it deletes the project's rows.
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";

const { values: args } = parseArgs({
  options: {
    runs: { type: "string", default: "10000" },
    senders: { type: "string", default: "32" },
    builders: { type: "string", default: "2" },
    tools: { type: "string", default: "4" },
    out: { type: "string" },
  },
});
const RUNS = Number(args.runs);
const SENDERS = Number(args.senders);
const BUILDERS = Number(args.builders);
const TOOLS = Number(args.tools);
process.env.LOG_LEVEL ??= "warn";
process.env.DATABASE_POOL_MAX ??= String(SENDERS + BUILDERS + 4);

const { assertLocalDatabase } = await import("@/lib/console/seed/local-database");
const { getDb } = await import("@/lib/platform/db/client");
const { parseTraceEvents } = await import("@/lib/ingest/trace-events/parse");
const { insertTraceEvents } = await import("@/lib/ingest/trace-events/queries");
const { buildProjectTraceTurns } = await import("@/lib/ledger/turns/build-job");
const { LOCAL_ORGANIZATION_ID: ORG } = await import("@/lib/adapters/oss/session");

assertLocalDatabase("run the turn build load test");
const db = getDb();
const PROJECT = "cccccccc-0000-4000-8000-000000000013";

await db.execute(sql`delete from projects where id = ${PROJECT}`);
for (const table of ["trace_turn_steps", "trace_turns", "trace_event_hits", "trace_events"]) {
  // clickhouse-write: the cleanup of a local load test; it never writes ClickHouse.
  await db.execute(sql`delete from ${sql.identifier(table)} where project_id = ${PROJECT}`);
}
await db.execute(
  sql`insert into projects (id, organization_id, name, slug) values (${PROJECT}, ${ORG}, 'Turn build load', 'turn-build-load')`,
);

/** One run: a search and the call of the tool it found, in a session of its own. */
function run(n: number) {
  const session = `load-${n}`;
  const tool = `tool_${n % TOOLS}`;
  const ts = Date.now();
  const base = { v: 2, session_id: session, source_id: `app-${n % TOOLS}` };
  const { valid, rejected } = parseTraceEvents([
    {
      ...base,
      ts,
      event_id: `${session}-s`,
      type: "search",
      query: "find the open tasks",
      origin: "agent",
      top_k: 1,
      hits: [{ tool_id: tool, score: 0.9 }],
    },
    { ...base, ts: ts + 1, event_id: `${session}-a`, type: "invoke_start", tool_id: tool, invocation_id: session },
    {
      ...base,
      ts: ts + 2,
      event_id: `${session}-b`,
      type: "invoke_end",
      tool_id: tool,
      invocation_id: session,
      took_ms: 40,
    },
  ]);
  if (rejected.length > 0) throw new Error(`rejected: ${JSON.stringify(rejected)}`);
  return valid.map((event) => ({ ...event, ingestSource: "runtime" as const }));
}

const buildDeps = {
  enqueueBuild: async () => null,
  enqueueReading: undefined,
  onBacklogDrained: undefined,
  onBacklogProgress: undefined,
  observability: { trackSystemEvent: async () => {} },
  salt: "load-test-salt",
};
const buildMs: number[] = [];
async function build() {
  const started = performance.now();
  const result = await buildProjectTraceTurns(PROJECT, buildDeps);
  buildMs.push(performance.now() - started);
  return result;
}

const startedAt = performance.now();
let next = 0;
let sending = true;
const senders = Array.from({ length: SENDERS }, async () => {
  while (next < RUNS) {
    const n = next++;
    await insertTraceEvents(PROJECT, run(n), db);
  }
});
const builders = Array.from({ length: BUILDERS }, async () => {
  while (sending) await build();
});
await Promise.all(senders);
sending = false;
await Promise.all(builders);
const sendMs = performance.now() - startedAt;
const liveBuilds = buildMs.length;
// The builds that ingest asks for after the last commits, until one reads nothing.
while ((await build()).pages > 0) {}

const [counts] = (
  (await db.execute(sql`
    select
      (select count(distinct session_id)::int from trace_events where project_id = ${PROJECT}) as runs,
      (select count(distinct e.session_id)::int from trace_events e
        where e.project_id = ${PROJECT}
          and not exists (select 1 from trace_turns t
            where t.project_id = e.project_id and t.session_id = e.session_id)) as without_turn,
      (select round(percentile_cont(0.5) within group (order by d))::int from (
        select extract(epoch from (t.created_at - max(e.received_at))) * 1000 as d
        from trace_turns t join trace_events e
          on e.project_id = t.project_id and e.session_id = t.session_id
        where t.project_id = ${PROJECT} group by t.id) s) as turn_lag_p50_ms,
      (select round(percentile_cont(0.95) within group (order by d))::int from (
        select extract(epoch from (t.created_at - max(e.received_at))) * 1000 as d
        from trace_turns t join trace_events e
          on e.project_id = t.project_id and e.session_id = t.session_id
        where t.project_id = ${PROJECT} group by t.id) s) as turn_lag_p95_ms`)) as unknown as {
    rows: Array<Record<string, number>>;
  }
).rows;

const sorted = [...buildMs].sort((a, b) => a - b);
const pct = (p: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0);
const summary = {
  runsSent: RUNS,
  runsStored: counts?.runs,
  runsWithoutTurn: counts?.without_turn,
  senders: SENDERS,
  builders: BUILDERS,
  sendSeconds: Math.round(sendMs / 100) / 10,
  builds: {
    live: liveBuilds,
    total: buildMs.length,
    sumMs: Math.round(buildMs.reduce((a, b) => a + b, 0)),
    p50Ms: pct(0.5),
    p95Ms: pct(0.95),
    maxMs: pct(1),
  },
  turnLagMs: { p50: counts?.turn_lag_p50_ms, p95: counts?.turn_lag_p95_ms },
};
console.log(JSON.stringify(summary, null, 2));
if (args.out) writeFileSync(args.out, `${JSON.stringify(summary, null, 2)}\n`);
await db.execute(sql`select 1`);
process.exit(0);
