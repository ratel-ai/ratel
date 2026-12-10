import assert from "node:assert/strict";
import { before, test } from "node:test";
import { type PersistSpansDeps, persistDecodedSpans } from "@/lib/ingest/otlp/ingest-spans";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import {
  type Db,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import {
  getTraceAggregates,
  getTraceFacets,
  type ListTracesOptions,
  listTraces,
} from "@/lib/synthesis/traces/queries";

/**
 * RP-1798: with `unifiedRunStatus`, list_traces and get_run_stats match each filter on the run,
 * not on one span. "Tool X and duration ≥ 45 s" is a run that called X and ran 45 s or more:
 * the X call itself is short. The facets count runs, not spans.
 */

const T0 = Date.now() - 3_600_000;
const WINDOW = { since: new Date(T0 - 60_000), until: new Date(Date.now() + 60_000) };

type Call = { tool?: string; model?: string; failed?: boolean };
interface Shape {
  name: string;
  seconds: number;
  calls: Call[];
}

const RUNS: Shape[] = [
  // Matches: called lookup, ran 50 s. It calls lookup twice: one run, two spans.
  {
    name: "long-lookup",
    seconds: 50,
    calls: [{ model: "gpt-5.5" }, { tool: "lookup" }, { tool: "lookup" }, { model: "gpt-5.5" }],
  },
  // Called lookup, too short.
  { name: "short-lookup", seconds: 10, calls: [{ model: "gpt-5.5" }, { tool: "lookup" }] },
  // Long, another tool.
  { name: "long-search", seconds: 60, calls: [{ model: "gpt-5.5" }, { tool: "search" }] },
  // A tool call failed and the run recovered: not a failed run.
  {
    name: "recovered",
    seconds: 5,
    calls: [{ model: "gpt-5.5" }, { tool: "search", failed: true }, { model: "gpt-5.5" }],
  },
  // The last model call failed: a failed run.
  {
    name: "last-call-failed",
    seconds: 5,
    calls: [{ model: "gpt-5.5" }, { tool: "search" }, { model: "gpt-5.5", failed: true }],
  },
];

const hex = (n: number, length: number) => n.toString(16).padStart(length, "0");

function runSpans(index: number, shape: Shape): DecodedSpan[] {
  const traceId = hex(index + 1, 32);
  const rootId = hex((index + 1) * 256, 16);
  const start = T0 + index * 120_000;
  const base = {
    traceId,
    events: [],
    resourceAttributes: { "service.name": "agent" },
    scopeName: "agent",
  };
  const calls = shape.calls.map(
    (call, n): DecodedSpan => ({
      ...base,
      spanId: hex((index + 1) * 256 + n + 1, 16),
      parentSpanId: rootId,
      name: call.tool ? `execute_tool ${call.tool}` : "chat gpt-5.5",
      kind: 3,
      startUnixMs: start + (n + 1) * 1_000,
      endUnixMs: start + (n + 1) * 1_000 + 500,
      statusCode: call.failed ? 2 : 0,
      attributes: call.tool
        ? { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": call.tool }
        : {
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": call.model ?? "gpt-5.5",
            "gen_ai.usage.input_tokens": 100,
            "gen_ai.usage.output_tokens": 20,
          },
    }),
  );
  const root: DecodedSpan = {
    ...base,
    spanId: rootId,
    parentSpanId: null,
    name: `invoke_agent ${shape.name}`,
    kind: 1,
    startUnixMs: start,
    endUnixMs: start + shape.seconds * 1_000,
    statusCode: 0,
    attributes: { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "support" },
  };
  return [...calls, root];
}

function ingestDeps(db: Db): PersistSpansDeps {
  return {
    insertEventsWithMetrics: async (_projectId: string, rows: unknown[]) => rows.length,
    insertTraceEvents: async () => ({ accepted: 0 }),
    insertOtelSpans: (projectId: string, rows: Parameters<typeof insertOtelSpans>[1]) =>
      insertOtelSpans(projectId, rows, db),
    traceTurns: { enqueueBuild: async () => null, scheduleProjectDrain: () => {} },
    agentRunsEnabled: async () => false,
    agentSpanDedupe: null,
    logError: () => {},
    captureFailure: () => {},
  } as unknown as PersistSpansDeps;
}

let seeded: Promise<Db> | null = null;
function seededProject(): Promise<Db> {
  seeded ??= (async () => {
    const { db } = await setupDb();
    const context = { projectId: PROJECT_ID, organization: null, endpoint: "/v1/traces" };
    for (const [index, shape] of RUNS.entries()) {
      assert.ok((await persistDecodedSpans(runSpans(index, shape), context, ingestDeps(db))).ok);
    }
    return db;
  })();
  return seeded;
}

// Seeded in `before`, so the database belongs to the file and stays open for every test: one
// that a test opens is closed when that test ends.
before(() => seededProject());

async function matching(options: ListTracesOptions): Promise<string[]> {
  const db = await seededProject();
  const page = await listTraces(PROJECT_ID, { ...WINDOW, ...options, limit: 100 }, db);
  return page.items.map((trace) => trace.rootName.replace("invoke_agent ", "")).sort();
}

test("unifiedRunStatus: tool X and duration ≥ 45 s match the run that meets both", async () => {
  const filter = { tool: "lookup", minDurationMs: 45_000, unifiedRunStatus: true };
  assert.deepEqual(await matching(filter), ["long-lookup"]);
  const db = await seededProject();
  const stats = await getTraceAggregates(PROJECT_ID, { ...WINDOW, ...filter }, db);
  assert.equal(stats.count, 1, "get_run_stats counts the same run");
});

test("unifiedRunStatus: a picked tool and a picked model match on different spans of the run", async () => {
  const filter = { models: ["gpt-5.5"], tool: "lookup", unifiedRunStatus: true };
  assert.deepEqual(await matching(filter), ["long-lookup", "short-lookup"]);
});

test("unifiedRunStatus: token and cost ranges read the run's totals", async () => {
  // Each model call is 120 tokens: long-lookup and the two three-step runs make two.
  assert.deepEqual(await matching({ minTokens: 200, unifiedRunStatus: true }), [
    "last-call-failed",
    "long-lookup",
    "recovered",
  ]);
});

test("unifiedRunStatus: failed only is the shared rule, not any failed span", async () => {
  assert.deepEqual(await matching({ errorOnly: true, unifiedRunStatus: true }), [
    "last-call-failed",
  ]);
  const db = await seededProject();
  const stats = await getTraceAggregates(
    PROJECT_ID,
    { ...WINDOW, errorOnly: true, unifiedRunStatus: true },
    db,
  );
  assert.equal(stats.count, 1);
  assert.equal(stats.errorCount, 1);
});

test("unifiedRunStatus: facets count runs, not spans", async () => {
  const db = await seededProject();
  const facets = await getTraceFacets(PROJECT_ID, { ...WINDOW, unifiedRunStatus: true }, db);
  const tool = Object.fromEntries(facets.tool.map((entry) => [entry.value, entry.count]));
  assert.deepEqual(tool, { lookup: 2, search: 3 });
  const model = Object.fromEntries(facets.model.map((entry) => [entry.value, entry.count]));
  assert.deepEqual(model, { "gpt-5.5": 5 });
  const filtered = await getTraceFacets(
    PROJECT_ID,
    { ...WINDOW, minDurationMs: 45_000, unifiedRunStatus: true },
    db,
  );
  const longTools = Object.fromEntries(filtered.tool.map((entry) => [entry.value, entry.count]));
  assert.deepEqual(longTools, { lookup: 1, search: 1 }, "the duration range is the run's");
});

test("flag off: filters stay on one span and facets count spans, as before", async () => {
  assert.deepEqual(await matching({ tool: "lookup", minDurationMs: 45_000 }), []);
  assert.deepEqual(await matching({ errorOnly: true }), ["last-call-failed", "recovered"]);
  const db = await seededProject();
  const facets = await getTraceFacets(PROJECT_ID, WINDOW, db);
  const tool = Object.fromEntries(facets.tool.map((entry) => [entry.value, entry.count]));
  assert.deepEqual(tool, { lookup: 3, search: 3 });
});

test("unifiedRunStatus: a run of another project with the same trace id never makes a run match", async () => {
  const { client, db } = await setupDb();
  const other = "22222222-2222-4222-8222-222222222222";
  await client.exec(
    `insert into projects (id, organization_id, name, slug)
     select '${other}', organization_id, 'Other', 'other' from projects where id = '${PROJECT_ID}'`,
  );
  // short-lookup (10 s) here; in the other project the same trace id called lookup for 50 s.
  const ours = runSpans(1, RUNS[1]);
  const theirs = runSpans(1, { name: "other", seconds: 50, calls: [{ tool: "lookup" }] });
  for (const [projectId, spans] of [
    [PROJECT_ID, ours],
    [other, theirs],
  ] as const) {
    const context = { projectId, organization: null, endpoint: "/v1/traces" };
    assert.ok((await persistDecodedSpans(spans, context, ingestDeps(db))).ok);
  }
  const filter = { tool: "lookup", minDurationMs: 45_000, unifiedRunStatus: true };
  const page = await listTraces(PROJECT_ID, { ...WINDOW, ...filter, limit: 100 }, db);
  assert.deepEqual(page.items, []);
  const stats = await getTraceAggregates(PROJECT_ID, { ...WINDOW, ...filter }, db);
  assert.equal(stats.count, 0);
  const theirPage = await listTraces(other, { ...WINDOW, ...filter, limit: 100 }, db);
  assert.deepEqual(
    theirPage.items.map((trace) => trace.rootName),
    ["invoke_agent other"],
  );
});

test("unifiedRunStatus: a run with no root span fails and lasts as its first span says, in the list, the stats and the filters", async () => {
  const { db } = await setupDb();
  // No root: the first span (a failed lookup) represents the run, as in the list and stats rows.
  const spans = runSpans(0, {
    name: "rootless",
    seconds: 5,
    calls: [{ tool: "lookup", failed: true }, { model: "gpt-5.5" }],
  })
    .filter((span) => span.parentSpanId !== null)
    .map((span) => ({ ...span, parentSpanId: "ffffffffffffffff" }));
  const context = { projectId: PROJECT_ID, organization: null, endpoint: "/v1/traces" };
  assert.ok((await persistDecodedSpans(spans, context, ingestDeps(db))).ok);
  const stats = (options: ListTracesOptions) =>
    getTraceAggregates(PROJECT_ID, { ...WINDOW, unifiedRunStatus: true, ...options }, db);
  const all = await stats({});
  assert.equal(all.count, 1);
  assert.equal(all.errorCount, 1, "the run fails by its first span");
  assert.equal(all.p50DurationMs, 500, "the run lasts as its first span");
  assert.equal((await stats({ errorOnly: true })).count, 1, "failed only keeps it");
  assert.equal((await stats({ maxDurationMs: 600 })).count, 1, "its duration is its first span's");
  assert.equal((await stats({ minDurationMs: 1_000 })).count, 0);
});
