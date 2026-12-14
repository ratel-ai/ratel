import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import { loadInferredToolShare } from "@/lib/readings/trace-signals/inferred-tools-query";
import { loadReplies } from "@/lib/readings/trace-signals/outcomes/text-queries";
import { loadPartialFacts } from "@/lib/readings/trace-signals/partial-reading-query";
import { loadStepSpans } from "@/lib/readings/trace-signals/run-steps/query";
import { loadReplyRows } from "@/lib/readings/trace-signals/self-corrections/run-queries";
import { loadOtelFacts } from "@/lib/readings/trace-signals/signals/otel-facts-query";
import { PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { getProjectHomeEntityCounts } from "@/lib/views/home/queries";
import { loadSessionRuns } from "@/lib/views/session-chat/runs-load";
import { loadTurnTraceIds } from "@/lib/views/session-chat/turn-traces";

/**
 * The trace-signal facts and the single readers of the views give the same answer from
 * ClickHouse as from Postgres (ADR-0025, stage 5). Spans are seeded in Postgres and reach
 * ClickHouse through the backfill; each reader runs on both stores. Without
 * `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
let database: Awaited<ReturnType<typeof traceDatabase>>;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;
// biome-ignore lint/suspicious/noExplicitAny: each reader names its own narrow database type.
let db: any;

const NOW = new Date("2026-11-04T00:00:00Z");
const WINDOW = { start: new Date("2026-11-01T00:00:00Z"), end: NOW };

before(async () => {
  if (skip) return;
  database = await traceDatabase();
  db = database.db;
  await seed();
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, database.db, [PROJECT]);
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await database.client.close();
});

test("the run facts of the trace signals: roots and tool naming", { skip }, async () => {
  const facts = await same("loadOtelFacts", async () => {
    const read = await loadOtelFacts(PROJECT, WINDOW, db, 50_000, { runFacts: true });
    assert.ok(read && "roots" in read);
    return { roots: sorted(read.roots), toolNaming: sorted(read.toolNaming) };
  });
  assert.ok(Object.keys(facts.roots).length >= 3, "roots read");
  assert.ok(Object.keys(facts.toolNaming).length >= 2, "tool naming read");
  // A budget smaller than the roots keeps the oldest.
  await same("loadOtelFacts budget", async () => {
    const read = await loadOtelFacts(PROJECT, WINDOW, db, 2, { runFacts: true });
    return read && "roots" in read ? sorted(read.roots) : null;
  });
});

test("the partial reading, the inferred tools and the run steps", { skip }, async () => {
  for (const windowDays of [7, 30, 90] as const) {
    await same(`loadInferredToolShare ${windowDays}`, () =>
      loadInferredToolShare(PROJECT, { now: NOW, windowDays }, db),
    );
    await same(`loadPartialFacts ${windowDays}`, () =>
      loadPartialFacts(PROJECT, { now: NOW, windowDays }, db),
    );
  }
  const share = await loadInferredToolShare(PROJECT, { now: NOW, windowDays: 7 }, db);
  assert.deepEqual(share, { toolSpans: 3, inferred: 2 });
  for (const limit of [3, 50_000])
    await same(`loadStepSpans ${limit}`, async () => {
      const page = await loadStepSpans(PROJECT, WINDOW, db, limit);
      return {
        truncated: page.truncated,
        spans: page.spans.map((span) => JSON.stringify(normal(span))).sort(),
      };
    });
});

test("the replies of traces, from the spans' output", { skip }, async () => {
  const replies = await same("loadReplies", async () =>
    Object.fromEntries(await loadReplies(PROJECT, ["r1", "r2", "r3", "none"], db)),
  );
  assert.equal(replies.r1, "done: two files");
  await same("loadReplyRows", () => loadReplyRows(PROJECT, ["r1", "r2", "r3"], db));
});

test("the views: home counts, a session's runs and a turn's traces", { skip }, async () => {
  const counts = await same("getProjectHomeEntityCounts", () =>
    getProjectHomeEntityCounts(PROJECT, WINDOW.start, WINDOW.end, db),
  );
  assert.equal(counts.activeExperiments, 2);
  for (const session of ["chat-1", "r3", "none"])
    await same(`loadSessionRuns ${session}`, () => loadSessionRuns(PROJECT, session, db));
  const turns = await same("loadTurnTraceIds", async () =>
    Object.fromEntries(
      await loadTurnTraceIds(PROJECT, [TURN, "9a000000-0000-4000-8000-000000000099"], db),
    ),
  );
  assert.deepEqual(turns[TURN], ["r1"]);
});

const TURN = "9a000000-0000-4000-8000-000000000001";

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", read);
  assert.deepEqual(normal(fromCh), normal(pg), label);
  return pg;
}

function sorted<T>(map: ReadonlyMap<string, T> | undefined): Record<string, T> {
  return Object.fromEntries([...(map ?? [])].sort(([a], [b]) => (a < b ? -1 : 1)));
}

function normal(value: unknown): unknown {
  if (typeof value === "number")
    return Number.isInteger(value) ? value : Number(value.toPrecision(9));
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normal);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, item]) => [key, normal(item)]),
    );
  return value;
}

/**
 * Three runs of a chat and one alone: roots with an outcome, a release and run attributes; tool
 * calls named by an agent or not, inferred or not; model calls with tokens; replies in the spans'
 * output; experiments; and a turn of the ledger on the first run.
 */
async function seed(): Promise<void> {
  const tool = (name: string, extra: Record<string, unknown> = {}) => ({
    name: `execute_tool ${name}`,
    spanClass: "tool",
    operationName: "execute_tool",
    sessionId: "chat-1",
    attributes: { "gen_ai.tool.name": name, ...extra },
  });
  const output = (text: string) => ({
    "gen_ai.output.messages": [{ role: "assistant", parts: [{ type: "text", content: text }] }],
  });
  await database.seed([
    {
      id: "r1",
      startedAt: "2026-11-02T09:00:00Z",
      root: {
        name: "invoke_agent planner",
        operationName: "invoke_agent",
        sessionId: "chat-1",
        durationMs: 900,
        attributes: { "ratel.run.outcome": "completed", "service.version": " 1.2.0 " },
      },
      spans: [
        { ...tool("search", { "gen_ai.agent.name": "planner" }) },
        { ...tool("read", { "ratel.tool.inferred": true }), statusCode: 2, durationMs: 30 },
        {
          name: "chat model-a",
          spanClass: "llm_call",
          model: "model-a",
          inputTokens: 100,
          outputTokens: 20,
          sessionId: "chat-1",
          experimentName: "exp-1",
          experimentArm: "a",
          attributes: output("done: two files"),
        },
      ],
    },
    {
      id: "r2",
      startedAt: "2026-11-02T10:00:00Z",
      root: {
        name: "invoke_agent planner",
        operationName: "invoke_agent",
        sessionId: "chat-1",
        statusCode: 2,
        durationMs: 300,
        attributes: { "ratel.run.tool_calls": 2 },
      },
      spans: [
        { ...tool("search", { "ratel.tool.inferred": "true" }) },
        {
          name: "chat model-b",
          spanClass: "llm_call",
          model: "model-b",
          experimentName: "exp-2",
          experimentArm: " b ",
          attributes: output(""),
        },
      ],
    },
    {
      id: "r3",
      startedAt: "2026-11-03T12:00:00Z",
      root: { name: "run", durationMs: 50, attributes: { "ratel.run.outcome": "failed" } },
      spans: [
        { name: "step", durationMs: 10 },
        { name: "step", durationMs: 20, after: 1 },
        { name: "chat", spanClass: "llm_call", model: "model-a", experimentName: "exp-1" },
      ],
    },
    { id: "old", startedAt: "2026-10-01T00:00:00Z", root: { durationMs: 5 } },
  ]);
  await database.client.exec(`
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, started_at,
      ended_at, last_received_at)
    values ('${TURN}', '${PROJECT}', 'chat-1', 'otlp:r1', 'otlp', 'otlp',
      '2026-11-02T09:00:00Z', '2026-11-02T09:01:00Z', '2026-11-02T09:01:00Z');
  `);
}
