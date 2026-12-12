import assert from "node:assert/strict";
import { test } from "node:test";
import { asc, eq, type SQLWrapper, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { composition } from "@/lib/composition/ports";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { runtimeEventSources } from "@/lib/ingest/runtime-events/schema";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { jobs } from "@/lib/jobs/schema";
import { traceTurnSteps, traceTurns } from "@/lib/ledger/schema";
import {
  type AgentRunBackfillDeps,
  type AgentRunBackfillOptions,
  agentRunBackfillOptionsFromArgs,
  backfillAgentRuns,
} from "@/lib/ledger/turns/agent-run-backfill";
import {
  build,
  type Db,
  PROJECT_ID,
  type SendOptions,
  send,
  T0,
} from "@/lib/ledger/turns/run-sessions-test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The runs that were stored while `toolRunInsights` was off, on a real schema: after the backfill,
 * the ledger holds the rows and the turns that live ingest makes of the same exports with the
 * switch on.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const KEY = "chat.key";

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
    values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'One', 'one');
  `);
  return drizzle(client, { schema }) as unknown as Db;
}

const DEPS: AgentRunBackfillDeps = {
  agentRunsEnabled: async () => true,
  redaction: { enabled: async () => false, spans: async () => {} },
  sleep: async () => {},
};

const backfill = (
  db: Db,
  options: Partial<AgentRunBackfillOptions> = {},
  deps: Partial<AgentRunBackfillDeps> = {},
) =>
  backfillAgentRuns(db, { projectId: PROJECT_ID, apply: true, ...options }, { ...DEPS, ...deps });

const id = (n: number, width: number) => n.toString(16).padStart(width, "0");

/** Span `n` of trace `trace`, which starts `trace` seconds after T0. */
function span(
  trace: number,
  n: number,
  name: string,
  attributes: AttrMap,
  over: Partial<DecodedSpan> = {},
): DecodedSpan {
  const start = T0 + trace * 1_000 + n * 10;
  return {
    traceId: id(trace, 32),
    spanId: id(n, 16),
    parentSpanId: n === 1 ? null : id(1, 16),
    name,
    kind: 1,
    startUnixMs: start,
    endUnixMs: start + (n === 1 ? 900.25 : 5),
    attributes: { "gen_ai.operation.name": name.split(" ")[0]!, ...attributes },
    events: [],
    statusCode: 0,
    resourceAttributes: { "service.name": "order-service" },
    scopeName: "test",
    ...over,
  };
}

const ask = (text: string): AttrMap => ({
  "gen_ai.input.messages": JSON.stringify([
    { role: "user", parts: [{ type: "text", content: text }] },
  ]),
});
const session = (value: string): AttrMap => ({ "gen_ai.conversation.id": value });
const chat = (trace: number, n: number, attributes: AttrMap = {}) =>
  span(trace, n, "chat", { "gen_ai.request.model": "test-model", ...attributes });

/** Each kind of run: where its session, its ask, its name and its outcome come from. */
const EXPORTS: DecodedSpan[][] = [
  // Two runs of one session, with an ask, an agent and an end user.
  [
    span(1, 1, "invoke_agent helper", {
      ...session("conv-1"),
      ...ask("Where is my order?"),
      "gen_ai.agent.name": "helper",
      "user.id": "user-1",
    }),
    chat(1, 2),
    // A sub-agent is part of its parent's run.
    span(1, 3, "invoke_agent pricing", { "gen_ai.agent.name": "pricing" }),
  ],
  [span(2, 1, "invoke_agent helper", { ...session("conv-1"), ...ask("And the next one?") })],
  // The run names no session: a span of an earlier export of its trace does.
  [chat(3, 2, session("conv-2"))],
  [span(3, 1, "invoke_workflow order-sync", {})],
  // No session in the whole trace: the trace id stands in.
  [span(4, 1, "invoke_agent", { "error.type": "TimeoutError" }, { statusCode: 2 })],
  [span(5, 1, "invoke_agent helper", { "ratel.run.outcome": "failed" })],
  [span(6, 1, "invoke_agent helper", {}, { statusCode: 2 })],
  // A marked run inside an HTTP server span.
  [
    span(7, 1, "POST /chat", { "user.id": "user-2" }),
    span(7, 2, "invoke_agent helper", {
      "gen_ai.agent.invocation.root": true,
      ...session("conv-3"),
    }),
  ],
  // The project's own session key, on the run and on another span of its trace.
  [span(8, 1, "invoke_agent helper", { [KEY]: "mapped-1", ...session("conv-4") })],
  [chat(9, 2, { [KEY]: "mapped-2" }), span(9, 1, "invoke_agent helper", session("conv-5"))],
  // A tool call before the run's own export.
  [span(10, 2, "execute_tool get_order", { "gen_ai.tool.name": "get_order" })],
  [span(10, 1, "invoke_agent helper", session("conv-6"))],
  // No run: an HTTP root with a model call.
  [span(11, 1, "GET /health", {}), chat(11, 2)],
];

async function sendAll(db: Db, options: SendOptions) {
  for (const spans of EXPORTS) await send(db, spans, { sessionKeys: [KEY], ...options });
}

const runRows = async (db: Db) =>
  (
    await db
      .select()
      .from(traceEvents)
      .where(eq(traceEvents.type, "agent_run"))
      .orderBy(asc(traceEvents.id))
  ).map(({ receivedAt: _, ...row }) => row);

/** The turns with their steps, without the ids and the receipt times of one database. */
async function turns(db: Db) {
  const steps = await db.select().from(traceTurnSteps).orderBy(asc(traceTurnSteps.ordinal));
  const rows = await db.select().from(traceTurns).orderBy(asc(traceTurns.turnKey));
  return rows.map(({ id: turnId, createdAt: _c, updatedAt: _u, lastReceivedAt: _r, ...turn }) => ({
    ...turn,
    steps: steps
      .filter((step) => step.turnId === turnId)
      .map(({ id: _i, turnId: _t, receivedAt: _s, endReceivedAt: _e, ...step }) => step),
  }));
}

test("the backfilled rows and turns equal those of live ingest with the switch on", async () => {
  const live = await setup();
  await sendAll(live, { flag: true });
  await build(live);

  const older = await setup();
  await sendAll(older, { flag: false });
  // The builds that ran while the switch was off moved the cursor past these exports.
  await build(older, { flag: false });
  assert.deepEqual(await runRows(older), []);

  const result = await backfill(older, { batchSize: 2 });
  assert.equal(result.missing, 10);
  assert.equal(result.written, 10);
  assert.deepEqual(await runRows(older), await runRows(live));
  assert.equal((await runRows(older)).length, 10);

  await build(older);
  assert.deepEqual(await turns(older), await turns(live));
});

test("a run that came in one export with its tool calls gets the turn of a run that came after them", async () => {
  const run = span(1, 1, "invoke_agent helper", session("conv-1"));
  const call = span(1, 2, "execute_tool get_order", {
    "gen_ai.tool.name": "get_order",
    ...session("conv-1"),
  });
  const live = await setup();
  await send(live, [call], { flag: true });
  await send(live, [run], { flag: true });
  await build(live);
  const older = await setup();
  await send(older, [run, call], { flag: false });
  await build(older, { flag: false });
  await backfill(older);
  await build(older);
  assert.deepEqual(await turns(older), await turns(live));
});

test("a dry run counts and writes nothing, and a second run adds nothing", async () => {
  const db = await setup();
  await sendAll(db, { flag: false });
  const before = await db.select().from(traceEvents).orderBy(asc(traceEvents.id));

  const dry = await backfill(db, { apply: false });
  assert.deepEqual(
    [dry.runs, dry.present, dry.missing, dry.written, dry.buildQueued],
    [10, 0, 10, 0, false],
  );
  assert.deepEqual(await db.select().from(traceEvents).orderBy(asc(traceEvents.id)), before);
  assert.deepEqual(await db.select().from(jobs), []);

  const first = await backfill(db);
  assert.equal(first.written, 10);
  assert.equal(first.buildQueued, true);
  await build(db);
  const stored = await db.select().from(traceEvents).orderBy(asc(traceEvents.id));
  const built = await turns(db);
  await db.delete(jobs);

  const second = await backfill(db);
  assert.deepEqual(
    [second.runs, second.present, second.missing, second.written, second.buildQueued],
    [10, 10, 0, 0, false],
  );
  assert.deepEqual(await db.select().from(traceEvents).orderBy(asc(traceEvents.id)), stored);
  await build(db);
  assert.deepEqual(await turns(db), built);
});

test("the time limits keep the other runs out", async () => {
  const db = await setup();
  await sendAll(db, { flag: false });
  const result = await backfill(db, {
    since: new Date(T0 + 4_000),
    until: new Date(T0 + 6_000),
  });
  assert.equal(result.written, 2);
  assert.deepEqual((await runRows(db)).map((row) => row.traceId).sort(), [id(4, 32), id(5, 32)]);
});

test("with the switch off for the project it writes nothing and stops", async () => {
  const db = await setup();
  await sendAll(db, { flag: false });
  const off = { agentRunsEnabled: async () => false };
  await assert.rejects(backfill(db, {}, off), /toolRunInsights is off/);
  assert.deepEqual(await runRows(db), []);
  assert.equal((await backfill(db, { apply: false }, off)).missing, 10);
});

test("a run that a build passed while the backfill wrote it is dated again and built", async () => {
  const db = await setup();
  await sendAll(db, { flag: false });
  // A build that read its page before the backfill committed moves the cursor past the new rows.
  let waits = 0;
  await db.insert(jobs).values({
    projectId: PROJECT_ID,
    kind: "build_trace_turns",
    status: "running",
    startedAt: new Date(Date.now() - 1_000),
  });
  const result = await backfill(
    db,
    { pauseMs: 0 },
    {
      sleep: async () => {
        waits += 1;
        await db.update(projects).set({ traceTurnsBuiltThrough: sql`clock_timestamp()` });
        await db.update(jobs).set({ status: "done" }).where(eq(jobs.status, "running"));
      },
    },
  );
  assert.equal(waits, 1);
  assert.equal(result.written, 10);
  assert.equal(result.redated, 10);
  // The period that the owner would undo holds the new receipt times.
  const [outside] = await db
    .select({ rows: sql<number>`count(*)::int` })
    .from(traceEvents)
    .where(
      sql`${traceEvents.type} = 'agent_run' and ${traceEvents.receivedAt} not between
        ${result.writtenPeriod?.first}::timestamptz and ${result.writtenPeriod?.last}::timestamptz`,
    );
  assert.equal(outside?.rows, 0);
  await build(db);
  assert.equal((await turns(db)).filter((turn) => turn.steps.some(isRun)).length, 10);
});

const isRun = (step: { kind: string }) => step.kind === "agent";

test("a run the SDK's own facts replace is not written, as in live ingest", async () => {
  const db = await setup();
  await sendAll(db, { flag: false });
  await db.insert(runtimeEventSources).values({
    projectId: PROJECT_ID,
    sourceId: "order-service",
    factsStartedAt: new Date(T0 + 5_500),
  });
  const result = await backfill(db);
  assert.deepEqual([result.missing, result.replaced, result.written], [5, 5, 5]);
});

test("a run of a trace that the edition did not analyze is not written, as in live ingest", async (t) => {
  const db = await setup();
  await sendAll(db, { flag: false });
  // The shape of an edition's filter: a table of its own, which has a trace id too.
  await db.execute(sql`create temp table metered (trace_id text)`);
  await db.execute(sql`insert into metered values (${id(1, 32)}), (${id(11, 32)})`);
  t.mock.method(
    composition.analysisFilter,
    "analyzedTraceCondition",
    async (_projectId: unknown, traceId: SQLWrapper) =>
      sql`not exists (select 1 from metered m where m.trace_id = ${traceId})`,
  );
  const result = await backfill(db);
  assert.deepEqual([result.runs, result.notAnalyzed, result.written], [10, 1, 9]);
});

test("an ask is redacted again when the project redacts, and an ask cut in an emoji is stored", async () => {
  const db = await setup();
  const exports = [
    [span(1, 1, "invoke_agent helper", { ...session("conv-1"), ...ask("mail ann@example.com") })],
    [span(2, 1, "invoke_agent helper", ask(`${"x".repeat(999)}😀`))],
  ];
  for (const spans of exports) await send(db, spans, { flag: false });
  await backfill(
    db,
    {},
    {
      redaction: {
        enabled: async () => true,
        spans: async (_projectId, spans) => {
          for (const { attributes } of spans)
            for (const [key, value] of Object.entries(attributes))
              if (typeof value === "string")
                attributes[key] = value.replace("ann@example.com", "[EMAIL]");
        },
      },
    },
  );
  const rows = (await runRows(db)).sort((a, b) => (a.traceId! < b.traceId! ? -1 : 1));
  assert.equal(rows[0]!.payload.prompt, "mail [EMAIL]");
  assert.equal(rows[0]!.sessionId, "conv-1");
  assert.equal(rows[1]!.payload.prompt, `${"x".repeat(999)}\uFFFD`);
});

test("the arguments: a project is required, and a wrong one stops the script", () => {
  const read = (...argv: string[]) => agentRunBackfillOptionsFromArgs(argv);
  const project = ["--project", PROJECT_ID];
  assert.equal(read(...project).apply, false);
  assert.deepEqual(
    read(...project, "--apply", "--until", "2026-12-01T00:00:00Z", "--pause-ms", "0"),
    {
      projectId: PROJECT_ID,
      apply: true,
      until: new Date("2026-12-01T00:00:00Z"),
      batchSize: 500,
      pauseMs: 0,
    },
  );
  assert.throws(() => read("--apply"), /--project/);
  assert.throws(() => read("--project", "acme"), /--project/);
  assert.throws(() => read(...project, "--aply"), /--aply/);
  assert.throws(() => read(...project, "--apply", "--dry-run"), /cannot go together/);
  assert.throws(() => read(...project, "--since", "yesterday"), /--since/);
  assert.throws(() => read(...project, "--batch-size", "0"), /--batch-size/);
});
