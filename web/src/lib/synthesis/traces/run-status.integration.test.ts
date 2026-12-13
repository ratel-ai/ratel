import assert from "node:assert/strict";
import { test } from "node:test";
import { type PersistSpansDeps, persistDecodedSpans } from "@/lib/ingest/otlp/ingest-spans";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { listClosedTurnsPage } from "@/lib/ledger/closed-turns";
import { type BuildJobDeps, buildProjectTraceTurns } from "@/lib/ledger/turns/build-job";
import {
  closeIdleTraceTurns,
  getTraceTurnsCursor,
  listTurnEventHits,
  listTurnEventsPage,
  loadReloadableTurns,
  loadRunTraceTurns,
  writeTurnPage,
} from "@/lib/ledger/turns/queries";
import { loadAnalysisContext } from "@/lib/readings/trace-signals/signals/analysis-context";
import { computeSignals, signalWindow } from "@/lib/readings/trace-signals/signals/compute";
import {
  type Db,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { linkRunsPage } from "@/lib/readings/trace-signals/signals/linked-runs-query";
import { getTraceAggregates, getTraceSpans, listTraces } from "@/lib/synthesis/traces/queries";
import { buildRunSummary } from "@/lib/synthesis/traces/v2/run-summary";
import { runStatus } from "@/lib/synthesis/traces/v2/runs";

/**
 * RP-1797, the seeded differential test: one project of eight agent runs, ingested as in
 * production (spans, their `trace_events`, the turn build), then counted by each surface that
 * reports failed runs: list_traces (its row status) and its Failed filter, get_run_stats, the
 * Runs page header and the Overview (`getTraceAggregates`), the trace page (`buildRunSummary`)
 * and Agent health (the signal reading's daily buckets). All count the same runs as failed.
 */

const T0 = Date.now() - 2 * 3_600_000;
/** After the 30 minute idle close of every run. */
const LATER = new Date(Date.now() + 31 * 60_000);
const WINDOW = { since: new Date(T0 - 60_000), until: new Date(Date.now() + 60_000) };

type Step = { kind: "chat" | "tool"; failed?: boolean; finish?: string };
interface RunShape {
  name: string;
  steps: Step[];
  rootFailed?: boolean;
  rootAttrs?: AttrMap;
  /** Under the shared rule. */
  failed: boolean;
}

const OK_STEPS: Step[] = [{ kind: "chat" }, { kind: "tool" }, { kind: "chat" }];
const RUNS: RunShape[] = [
  { name: "ok", steps: OK_STEPS, failed: false },
  { name: "root error", steps: OK_STEPS, rootFailed: true, failed: true },
  {
    name: "last model call failed",
    steps: [{ kind: "chat" }, { kind: "tool" }, { kind: "chat", failed: true }],
    failed: true,
  },
  {
    name: "a tool call failed, recovered",
    steps: [{ kind: "chat" }, { kind: "tool", failed: true }, { kind: "chat" }],
    failed: false,
  },
  {
    name: "an earlier model call failed, retried",
    steps: [{ kind: "chat", failed: true }, { kind: "tool" }, { kind: "chat" }],
    failed: false,
  },
  {
    name: "reported failed",
    steps: OK_STEPS,
    rootAttrs: { "ratel.run.outcome": "error" },
    failed: true,
  },
  {
    name: "the last tool call failed",
    steps: [{ kind: "chat" }, { kind: "tool", failed: true }],
    // FCI-73: the failed tool call is the run's last step.
    failed: true,
  },
  {
    name: "aborted",
    steps: [{ kind: "chat" }, { kind: "tool" }, { kind: "chat", finish: "abort" }],
    failed: false,
  },
];
const FAILED = RUNS.filter((run) => run.failed).length;

const hex = (n: number, length: number) => n.toString(16).padStart(length, "0");

/** One run: an `invoke_agent` root and its steps one second apart, each its own span. */
function runSpans(index: number, shape: RunShape): DecodedSpan[] {
  const traceId = hex(index + 1, 32);
  const rootId = hex((index + 1) * 256, 16);
  const start = T0 + index * 60_000;
  const base = {
    traceId,
    events: [],
    resourceAttributes: { "service.name": "agent" },
    scopeName: "agent",
  };
  const steps = shape.steps.map(
    (step, n): DecodedSpan => ({
      ...base,
      spanId: hex((index + 1) * 256 + n + 1, 16),
      parentSpanId: rootId,
      name: step.kind === "chat" ? "chat gpt-5.5" : "execute_tool lookup",
      kind: 3,
      startUnixMs: start + (n + 1) * 1_000,
      endUnixMs: start + (n + 1) * 1_000 + 500,
      statusCode: step.failed ? 2 : 0,
      attributes:
        step.kind === "chat"
          ? {
              "gen_ai.operation.name": "chat",
              "gen_ai.provider.name": "openai",
              "gen_ai.request.model": "gpt-5.5",
              "gen_ai.usage.input_tokens": 100,
              "gen_ai.usage.output_tokens": step.finish === "abort" ? 0 : 20,
              "gen_ai.response.finish_reasons": [step.finish ?? "tool_calls"],
            }
          : { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "lookup" },
    }),
  );
  const root: DecodedSpan = {
    ...base,
    spanId: rootId,
    parentSpanId: null,
    name: "invoke_agent support",
    kind: 1,
    startUnixMs: start,
    endUnixMs: start + (shape.steps.length + 1) * 1_000,
    statusCode: shape.rootFailed ? 2 : 0,
    attributes: {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "support",
      "gen_ai.conversation.id": `run-${index}`,
      ...shape.rootAttrs,
    },
  };
  return [...steps, root];
}

function ingestDeps(db: Db): PersistSpansDeps {
  return {
    insertEventsWithMetrics: async (_projectId: string, rows: unknown[]) => rows.length,
    insertTraceEvents: (projectId: string, rows: Parameters<typeof insertTraceEvents>[1]) =>
      insertTraceEvents(projectId, rows, db),
    insertOtelSpans: (projectId: string, rows: Parameters<typeof insertOtelSpans>[1]) =>
      insertOtelSpans(projectId, rows, db),
    traceTurns: { enqueueBuild: async () => null, scheduleProjectDrain: () => {} },
    agentSpanDedupe: null,
    logError: () => {},
    captureFailure: () => {},
  } as unknown as PersistSpansDeps;
}

function buildDeps(db: Db): Partial<BuildJobDeps> {
  return {
    now: () => LATER,
    getCursor: (p) => getTraceTurnsCursor(p, db),
    listEvents: (p, since, _db, limit) => listTurnEventsPage(p, since, db, limit),
    listHits: (ids) => listTurnEventHits(ids, db),
    loadTurns: (p, sessions, keys, reach) => loadReloadableTurns(p, sessions, keys, reach, db),
    loadRunTurns: (p, traceIds, runIds) => loadRunTraceTurns(p, traceIds, runIds, db),
    writePage: (input) => writeTurnPage(input, db),
    closeIdle: (p, before, now) => closeIdleTraceTurns(p, before, now, db),
    enqueueBuild: async () => null,
    enqueueReading: async () => null,
    onBacklogDrained: async () => null,
    onBacklogProgress: async () => null,
    observability: { trackSystemEvent: async () => {} },
    salt: "test-salt",
  };
}

async function seededProject(): Promise<Db> {
  const { db } = await setupDb();
  const context = { projectId: PROJECT_ID, organization: null, endpoint: "/v1/traces" };
  for (const [index, shape] of RUNS.entries()) {
    const result = await persistDecodedSpans(runSpans(index, shape), context, ingestDeps(db));
    assert.ok(result.ok, shape.name);
  }
  assert.equal((await buildProjectTraceTurns(PROJECT_ID, buildDeps(db))).outcome, "built");
  return db;
}

interface FailedCounts {
  listTraces: number;
  failedFilter: number;
  runStats: number;
  tracePage: number;
  agentHealth: number;
}

async function failedCounts(db: Db): Promise<FailedCounts> {
  const page = await listTraces(PROJECT_ID, { ...WINDOW, limit: 100 }, db);
  assert.equal(page.items.length, RUNS.length);
  const listed = page.items.filter((trace) => runStatus(trace) === "failed").length;
  // The Runs page's Failed filter and list_traces errorOnly.
  const filtered = await listTraces(PROJECT_ID, { ...WINDOW, errorOnly: true, limit: 100 }, db);
  // get_run_stats, the Runs page header and the Overview's Failed runs tile (`readTraces`).
  const aggregate = await getTraceAggregates(PROJECT_ID, WINDOW, db);
  let tracePage = 0;
  for (const trace of page.items) {
    const spans = await getTraceSpans(PROJECT_ID, trace.traceId, db);
    if (buildRunSummary(spans).status === "failed") tracePage += 1;
  }
  return {
    listTraces: listed,
    failedFilter: filtered.items.length,
    runStats: aggregate.errorCount,
    tracePage,
    agentHealth: await healthFailed(db),
  };
}

/** Agent health's failed runs: the runs that ended neither completed, stopped nor aborted. */
async function healthFailed(db: Db): Promise<number> {
  const window = signalWindow(new Date(LATER.getTime() + 60_000), 7);
  const { result } = await computeSignals(PROJECT_ID, window, {
    listPage: (p, range, _db, limit) => listClosedTurnsPage(p, range, db, limit),
    loadContext: (p, w, _db, options) => loadAnalysisContext(p, w, db, options),
    linkPage: (p, turns) => linkRunsPage(p, turns, db),
  });
  let failed = 0;
  for (const day of result.summary.daily ?? []) {
    const otel = day.otel;
    if (!otel) continue;
    failed += otel.turns - otel.completed - (otel.stopped ?? 0) - (otel.aborted ?? 0);
  }
  return failed;
}

test("every surface counts the same failed runs (FCI-40)", async () => {
  const db = await seededProject();
  const counts = await failedCounts(db);
  assert.deepEqual(counts, {
    listTraces: FAILED,
    failedFilter: FAILED,
    runStats: FAILED,
    tracePage: FAILED,
    agentHealth: FAILED,
  });
});

test("get_run_stats counts the runs with any failed span apart", async () => {
  const db = await seededProject();
  const aggregate = await getTraceAggregates(PROJECT_ID, WINDOW, db);
  // Root error, last model call, the tool call, the earlier model call, the last tool call.
  assert.equal(aggregate.failedSpanCount, 5);
  assert.equal(aggregate.count, RUNS.length);
});
