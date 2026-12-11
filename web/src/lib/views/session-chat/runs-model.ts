import { agentRunName, isAgentRunSpan } from "@/lib/ingest/otlp/agent-run-span";
import { rootFailed } from "@/lib/readings/trace-signals/signals/run-outcome";

/**
 * A conversation of an agent host or a tool server, read as its runs
 * (RTL-410). Such a project never sees the person: Beluga MCP sees the calls
 * Claude Code or Codex made to its tools, an MCP server one call per request.
 * So Session replay lists the runs instead of chat bubbles: run 1 ok, run 2
 * failed, run 3 ok, each with the agent that called, how it ended, how long it
 * took, and the tool calls it made on its own time axis.
 *
 * A run is one trace. Its span is the root, or the span marked as the outermost
 * invocation below an HTTP server root (`agent-run-span.ts`). It failed when
 * that span errored, its `ratel.run.outcome` says so (`rootFailed`), or its
 * last call failed: the same rule as the Completed tile. Pure: the read is `runs-load.ts`. Names,
 * times and error types only, never content.
 */

/** One stored span, as much of `otel_spans` as the runs need. */
export interface RunSpanRow {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  operation: string | null;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  statusCode: number;
  /** The content-free attributes ingest kept (`gen_ai.*`, `ratel.*`, `error.type`, `service.version`). */
  attributes: Readonly<Record<string, unknown>>;
  /** The agent the span ran under, from the entity dimensions; null when none was found. */
  agentKey: string | null;
}

export interface SessionRunCall {
  spanId: string;
  tool: string;
  /** From the run's start. */
  startOffsetMs: number;
  durationMs: number;
  failed: boolean;
  errorType: string | null;
}

export interface SessionRun {
  /** 1-based, in start order. */
  index: number;
  traceId: string;
  /** The agent or workflow that ran: the run's own name (`agentRunName`), else the agent its calls name; null when none says. */
  caller: string | null;
  failed: boolean;
  /** The run's error type, else the last failed call's. */
  errorType: string | null;
  /** `ratel.run.outcome` as sent, when sent. */
  outcome: string | null;
  version: string | null;
  startedAt: string;
  durationMs: number;
  calls: SessionRunCall[];
  /** Time inside the calls, and its share of the run, in [0, 1]. */
  toolMs: number;
  toolShare: number;
}

export interface SessionRuns {
  runs: SessionRun[];
  /** Runs read past `maxRuns`, not shown. */
  hiddenRuns: number;
  failedRuns: number;
  totalCalls: number;
}

/** Runs a session shows at most. */
export const MAX_SESSION_RUNS = 200;

const str = (attrs: Readonly<Record<string, unknown>>, key: string): string | null => {
  const value = attrs[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

const isTool = (row: RunSpanRow): boolean => row.operation === "execute_tool";

function toolName(row: RunSpanRow): string {
  return (
    str(row.attributes, "gen_ai.tool.name") ??
    row.name.replace(/^execute_tool\s+/i, "").trim() ??
    row.name
  );
}

function errorTypeOf(row: RunSpanRow): string | null {
  return str(row.attributes, "error.type") ?? (row.statusCode === 2 ? "error" : null);
}

/** The run's attributes with its operation, which the row also keeps in its own column. */
const runFields = (row: RunSpanRow) => ({
  ...row,
  attributes: { ...row.attributes, "gen_ai.operation.name": row.operation },
});

function callerOf(run: RunSpanRow | null, calls: readonly RunSpanRow[]): string | null {
  const fields = run && runFields(run);
  return (
    (fields && isAgentRunSpan(fields) ? agentRunName(fields) : null) ??
    (run && str(run.attributes, "gen_ai.agent.name")) ??
    calls.map((c) => str(c.attributes, "gen_ai.agent.name")).find((name) => name !== null) ??
    run?.agentKey ??
    null
  );
}

const at = (iso: string): number => Date.parse(iso);

function runOf(spans: readonly RunSpanRow[], index: number): SessionRun {
  const ordered = [...spans].sort(
    (a, b) => at(a.startedAt) - at(b.startedAt) || (a.spanId < b.spanId ? -1 : 1),
  );
  const root = ordered.find((s) => s.parentSpanId === null) ?? null;
  const anchor = root ?? ordered[0]!;
  const start = at(anchor.startedAt);
  const end = Math.max(...ordered.map((s) => at(s.endedAt)));
  const toolSpans = ordered.filter(isTool);
  const calls = toolSpans.map(
    (row): SessionRunCall => ({
      spanId: row.spanId,
      tool: toolName(row),
      startOffsetMs: Math.max(0, at(row.startedAt) - start),
      durationMs: row.durationMs,
      failed: row.statusCode === 2 || str(row.attributes, "error.type") !== null,
      errorType:
        row.statusCode === 2 || str(row.attributes, "error.type") ? errorTypeOf(row) : null,
    }),
  );
  const run = ordered.find((s) => isAgentRunSpan(runFields(s))) ?? root;
  const outcome = run ? str(run.attributes, "ratel.run.outcome") : null;
  const lastFailed = calls.at(-1)?.failed ?? false;
  const failed = lastFailed || (run ? rootFailed(run.statusCode, outcome) : false);
  const lastFailedCall = calls.findLast((c) => c.failed);
  const runError = run && !isTool(run) ? errorTypeOf(run) : null;
  const durationMs = Math.max(root?.durationMs ?? 0, end - start);
  const toolMs = calls.reduce((sum, c) => sum + c.durationMs, 0);
  return {
    index,
    traceId: anchor.traceId,
    caller: callerOf(run, toolSpans),
    failed,
    errorType: failed ? (runError ?? lastFailedCall?.errorType ?? null) : null,
    outcome,
    version: run ? str(run.attributes, "service.version") : null,
    startedAt: anchor.startedAt,
    durationMs,
    calls,
    toolMs,
    toolShare: durationMs > 0 ? Math.min(1, toolMs / durationMs) : 0,
  };
}

/** The session's runs in start order, the first `maxRuns` shown. */
export function sessionRuns(
  rows: readonly RunSpanRow[],
  options: { maxRuns?: number } = {},
): SessionRuns {
  const max = options.maxRuns ?? MAX_SESSION_RUNS;
  const byTrace = new Map<string, RunSpanRow[]>();
  for (const row of rows) {
    const list = byTrace.get(row.traceId) ?? [];
    list.push(row);
    byTrace.set(row.traceId, list);
  }
  const all = [...byTrace.values()]
    .map((spans) => runOf(spans, 0))
    .sort((a, b) => at(a.startedAt) - at(b.startedAt) || (a.traceId < b.traceId ? -1 : 1))
    .map((run, i) => ({ ...run, index: i + 1 }));
  const runs = all.slice(0, max);
  return {
    runs,
    hiddenRuns: all.length - runs.length,
    failedRuns: all.filter((run) => run.failed).length,
    totalCalls: all.reduce((sum, run) => sum + run.calls.length, 0),
  };
}
