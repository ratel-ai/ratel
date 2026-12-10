import { type PersistSpansDeps, persistDecodedSpans } from "@/lib/ingest/otlp/ingest-spans";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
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
import { HEALTH_SCORE_VERSION, healthScore } from "@/lib/readings/trace-signals/health-score";
import { readRunSteps } from "@/lib/readings/trace-signals/run-steps/read";
import {
  type ComputeJobDeps,
  computeProjectTraceSignals,
} from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  PROJECT_ID,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { setRunHealthScore } from "@/lib/readings/trace-signals/signals/queries";
import { TOOL_RUN_MINING } from "@/lib/readings/trace-signals/tool-run-insights";
import { loadHealthPageModel, type PageModelDeps } from "@/lib/views/health/page-model";

/**
 * Runs with no tool call from an OTLP export to Agent health, on PGlite: spans as an exporter sends
 * them, through ingest, the turn build and one signal run, then the page model. Synthetic data.
 */

const MINUTE = 60_000;
/** Past the idle close of every run. */
export const READ_AT = new Date(Date.now() + 31 * MINUTE);
const STATUS_ERROR = 2;

export interface RunSpec {
  /** The run span's own attributes: an outcome, an error type. */
  attributes?: AttrMap;
  /** The run span ended in an error. */
  failed?: boolean;
  /** The run's last model call was cut off before an answer. */
  cutOff?: boolean;
  /** One `execute_tool` span under the run; `failed`: the call ended in an error. */
  tool?: "ok" | "failed";
  /** The `price_order` step of the run ended in an error. */
  stepFailed?: boolean;
  /** Model calls alone, with no run span. */
  noRunSpan?: boolean;
}

const hex = (n: number, length: number) => n.toString(16).padStart(length, "0");

/** One `order-sync` run: the run span over two plain steps and a model call in the second one. */
export function orderSyncSpans(run: RunSpec, index: number): DecodedSpan[] {
  const start = Date.now() - 120 * MINUTE + index * 10_000;
  const id = (n: number) => hex((index + 1) * 16 + n, 16);
  const span = (n: number, over: Partial<DecodedSpan>, attributes: AttrMap = {}): DecodedSpan => ({
    traceId: hex(index + 1, 32),
    spanId: id(n),
    parentSpanId: id(0),
    name: "span",
    kind: 1,
    startUnixMs: start,
    endUnixMs: start + 1_000,
    events: [],
    statusCode: 0,
    resourceAttributes: { "service.name": "order-service" },
    scopeName: "test",
    attributes,
    ...over,
  });
  const chat = span(
    3,
    {
      name: "chat test-model",
      kind: 3,
      parentSpanId: run.noRunSpan ? null : id(2),
      startUnixMs: start + 1_200,
      endUnixMs: start + 2_200,
    },
    {
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "test-model",
      "gen_ai.usage.input_tokens": 10,
      "gen_ai.usage.output_tokens": run.cutOff ? 0 : 5,
      "gen_ai.response.finish_reasons": [run.cutOff ? "aborted" : "stop"],
    },
  );
  if (run.noRunSpan) return [chat];
  return [
    span(1, { name: "load_order", endUnixMs: start + 400 }),
    span(2, {
      name: "price_order",
      startUnixMs: start + 500,
      endUnixMs: start + 3_500,
      statusCode: run.stepFailed ? STATUS_ERROR : 0,
    }),
    chat,
    ...(run.tool
      ? [
          span(
            4,
            {
              name: "execute_tool get_order",
              startUnixMs: start + 3_600,
              endUnixMs: start + 3_700,
              statusCode: run.tool === "failed" ? STATUS_ERROR : 0,
            },
            { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "get_order" },
          ),
        ]
      : []),
    span(
      0,
      {
        name: "invoke_agent order-sync",
        parentSpanId: null,
        endUnixMs: start + 4_000,
        statusCode: run.failed ? STATUS_ERROR : 0,
      },
      {
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.agent.name": "order-sync",
        ...run.attributes,
      },
    ),
  ];
}

/** Exports the runs, then builds their turns, with `toolRunInsights` on (a run span makes a turn). */
export async function sendRuns(
  db: Db,
  runs: readonly RunSpec[],
  { from = 0, build = true }: { from?: number; build?: boolean } = {},
): Promise<void> {
  const context = { projectId: PROJECT_ID, organization: null, endpoint: "/v1/traces" };
  const spans = runs.flatMap((run, i) => orderSyncSpans(run, from + i));
  const stored = await persistDecodedSpans(spans, context, ingestDeps(db));
  if (!stored.ok) throw new Error("ingest failed");
  if (build) await buildProjectTraceTurns(PROJECT_ID, buildDeps(db));
}

/** One signal run over the window, as the job runs it. */
export async function readHealth(
  db: Db,
  { at = READ_AT, ...over }: Partial<ComputeJobDeps> & { at?: Date } = {},
): Promise<void> {
  const result = await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "manual" },
    jobDeps(db, at, [], {
      workflowMining: async () => TOOL_RUN_MINING,
      readRunSteps: (projectId, window) => readRunSteps(projectId, window, db),
      storeHealthScore: (_projectId, runId, turnsRead, pillars, basis) =>
        setRunHealthScore(
          runId,
          { version: HEALTH_SCORE_VERSION, value: healthScore([], turnsRead, pillars), ...basis },
          db,
        ),
      ...over,
    }),
  );
  if (result.outcome !== "completed") throw new Error(`the signal run is ${result.outcome}`);
}

/** The page model with the switch on or off, `toolRunInsights` on. */
export function loadModel(db: Db, on: boolean, over: Partial<PageModelDeps> = {}) {
  return loadHealthPageModel({ projectId: PROJECT_ID, windowDays: 7 }, "production", {
    db,
    getLimits: async () => ({
      agentHealthSignalsShown: Number.POSITIVE_INFINITY,
      agentHealthEvidenceTurns: 0,
      agentHealthWindowDays: 30,
    }),
    now: () => READ_AT,
    fixedWindowOn: async () => false,
    toollessRunsOn: async () => on,
    runSpansMakeRuns: async () => true,
    ...over,
  });
}

function ingestDeps(db: Db): PersistSpansDeps {
  return {
    insertEventsWithMetrics: async (_projectId: string, rows: unknown[]) => rows.length,
    insertTraceEvents: (projectId: string, rows: Parameters<typeof insertTraceEvents>[1]) =>
      insertTraceEvents(projectId, rows, db),
    insertOtelSpans: (
      projectId: string,
      rows: Parameters<typeof insertOtelSpans>[1],
      _db: unknown,
      options?: Parameters<typeof insertOtelSpans>[3],
    ) => insertOtelSpans(projectId, rows, db, options),
    traceTurns: { enqueueBuild: async () => null, scheduleProjectDrain: () => {} },
    agentRunsEnabled: async () => true,
    agentSpanDedupe: null,
    logError: (message: string, error: unknown) => {
      throw new Error(message, { cause: error });
    },
    captureFailure: () => {},
  } as unknown as PersistSpansDeps;
}

function buildDeps(db: Db): Partial<BuildJobDeps> {
  return {
    now: () => READ_AT,
    readsAgentRuns: async () => true,
    getCursor: (p) => getTraceTurnsCursor(p, db),
    listEvents: (p, since, _db, limit, types) => listTurnEventsPage(p, since, db, limit, types),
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
