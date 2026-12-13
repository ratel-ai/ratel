import type { CloudEvent } from "@/lib/ingest/cloud-schema";
import {
  FOLD_TRIGGER_TYPES,
  type IntentGraphFoldScheduleDeps,
  isOtlpFoldTrigger,
  scheduleIntentGraphFold,
} from "@/lib/ingest/trace-events/fold-schedule";
import type { ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import type { insertTraceEvents as insertTraceEventsFn } from "@/lib/ingest/trace-events/queries";
import {
  AGENT_RUN_EVENT_TYPE,
  scheduleTraceTurnBuild,
  type TraceTurnsIngestDeps,
} from "@/lib/ingest/trace-events/turns-schedule";
import type { LogError } from "@/lib/platform/logger";
import type { Organization } from "@/lib/platform/organizations";
import { agentHealthToolRows } from "./agent-health-bridge";
import { deriveGatewaySearches, deriveRatelSearches } from "./derive-search";
import type { SpanDimensionsById } from "./dimensions";
import type { SettleRequest, settleRunSessions as settleRunSessionsFn } from "./run-sessions";
import type { FindRuntimeInvokes } from "./runtime-duplicates";
import type { DecodedSpan } from "./types";

/**
 * The analysis steps of trace ingest: the ledger rows that analysis reads (searches, Agent health
 * tool calls, model calls and runs), the jobs they start (the intent graph fold, the turn build)
 * and the session of each run. Ingest runs them for the traces it analyzes, and the reanalysis of
 * a stored trace (`ledger/turns/trace-reanalysis.ts`) runs them later for a trace that ingest
 * stored and did not analyze. Every row id is deterministic, so a second run adds no row.
 */

export interface TraceAnalysisDeps extends IntentGraphFoldScheduleDeps {
  insertTraceEvents: typeof insertTraceEventsFn;
  traceTurns?: TraceTurnsIngestDeps;
  findRuntimeInvokes?: FindRuntimeInvokes;
  /** Gives a run whose own span names no session the one of its trace. Absent, it keeps its trace id. */
  settleRunSessions?: typeof settleRunSessionsFn;
  logError: LogError;
  /** Report a processing failure that did not stop the batch (or did). */
  captureFailure: (error: unknown) => void;
}

/** A stored model call of an analyzed trace: its messages can hold a search. */
export interface AnalysisCall {
  traceId: string | null;
  payload: CloudEvent | null | undefined;
  dedupeHash: string | null | undefined;
  occurredAt: Date;
  /** The `service.name` of the call's anchor span. */
  sourceId: string | null;
}

/** What the analysis rows are derived from: only spans and calls of analyzed traces. */
export interface TraceAnalysisInput {
  projectId: string;
  spans: DecodedSpan[];
  calls: readonly AnalysisCall[];
  dimensions: SpanDimensionsById;
  /** The clock for a span without a usable time. Absent, now. */
  receivedAt: Date | undefined;
  /** The project's own session id keys. */
  sessionKeys: readonly string[];
}

/** Where the rows go and which jobs they start. */
export interface TraceAnalysisContext {
  projectId: string;
  organization: Organization | null;
  /** The lane, for failure reports. */
  endpoint: string;
  /** Kick the intent graph fold when a row is an ask or a tool call. */
  foldIntentGraph: boolean;
  /** The caller delivers the rows again after a failure: their jobs start even when no row is new. */
  redelivers: boolean;
}

/**
 * The ledger rows of the analyzed traces: the searches of the model calls' messages and of the
 * SDK's `ratel.search` spans, and the Agent health rows of the spans.
 */
export async function deriveAnalysisRows(
  input: TraceAnalysisInput,
  deps: Pick<TraceAnalysisDeps, "traceTurns" | "findRuntimeInvokes" | "logError">,
): Promise<ParsedTraceEvent[]> {
  const { projectId, spans, calls, dimensions, receivedAt, sessionKeys } = input;
  // Bridge OTel hosts into the intents pipeline: lift the search_capabilities
  // queries captured in message content into gateway_search trace events, and the
  // SDK funnel's anchor-less `ratel.search` spans into native search events (those
  // batches carry no LLM calls at all, so this must not hide behind the calls).
  const ratelDerived = deriveRatelSearches(spans, receivedAt, sessionKeys);
  // When the SDK's spans ride the same trace as the host's LLM call (capture on
  // for both), the same search appears twice in one batch: as a captured
  // search_capabilities tool_call AND as a ratel.search span. Keep the span row
  // (it's richer: hit_count, took_ms) and drop the message-derived duplicate.
  const sdkQueries = new Set(ratelDerived.map((r) => r.query).filter(Boolean));
  return [
    ...calls
      .flatMap((call) =>
        call.payload && call.dedupeHash
          ? deriveGatewaySearches(call.payload, {
              dedupeHash: call.dedupeHash,
              occurredAt: call.occurredAt,
              endUserId: null,
              sourceId: call.sourceId,
            })
          : [],
      )
      .filter((g) => !sdkQueries.has(g.query)),
    ...ratelDerived,
    // Agent health: the host's own tool-call spans as ledger invocations.
    ...(await agentHealthToolRows(
      spans,
      projectId,
      {
        traceTurns: deps.traceTurns,
        findRuntimeInvokes: deps.findRuntimeInvokes,
        logError: deps.logError,
      },
      dimensions,
      receivedAt,
      sessionKeys,
    )),
  ];
}

/**
 * Stores the rows, then kicks the intent graph fold and the turn build for what is new. Returns
 * how many rows are new. Throws when the rows cannot be stored.
 */
export async function storeAnalysisRows(
  derived: readonly ParsedTraceEvent[],
  context: TraceAnalysisContext,
  deps: TraceAnalysisDeps,
): Promise<number> {
  if (derived.length === 0) return 0;
  const { projectId, organization, endpoint, foldIntentGraph, redelivers } = context;
  const stored = await deps.insertTraceEvents(projectId, [...derived]);
  const added = stored?.accepted ?? derived.length;
  // A delivery that stored these rows can have ended before their jobs were queued.
  const starting = redelivers ? derived.length : added;
  // What the Cloud-built intent graph learns from: a plain agent trace's
  // ask or tool call, or a runtime's own search span exported this way.
  if (
    foldIntentGraph &&
    starting > 0 &&
    derived.some((event) => FOLD_TRIGGER_TYPES.has(event.type) || isOtlpFoldTrigger(event))
  ) {
    await scheduleIntentGraphFold(deps, projectId, endpoint);
  }
  await scheduleTraceTurnBuild(deps.traceTurns, {
    projectId,
    organization,
    eventTypes: derived.map((event) => event.type),
    accepted: starting,
    endpoint,
    logError: deps.logError,
  });
  return added;
}

/** A stored span's trace and the session it was stored with. */
export interface SpanSession {
  traceId: string;
  sessionId: string | null;
}

/**
 * Gives the runs of the analyzed traces the session of their trace, after their rows and spans are
 * stored, and asks for a turn build when one changed. False when it failed: logged, and the runs
 * keep the session they have.
 */
export async function settleAnalyzedSessions(
  analyzed: readonly DecodedSpan[],
  derived: readonly ParsedTraceEvent[],
  spanSessions: readonly SpanSession[],
  context: Pick<TraceAnalysisContext, "projectId" | "organization" | "endpoint"> & {
    /** The sessions can come from the project's own session id keys (ADR-0026). */
    mapped: boolean;
  },
  deps: Pick<TraceAnalysisDeps, "traceTurns" | "settleRunSessions" | "logError" | "captureFailure">,
): Promise<boolean> {
  const { mapped, ...scope } = context;
  return settleSessions(
    { traceIds: tracesToSettle(analyzed, derived, spanSessions, mapped), mapped },
    scope,
    deps,
  );
}

/**
 * The traces whose run may take its session from another span (`run-sessions.ts`): those with a
 * session id in this export, or with a run that names none. Left out, the common case: the root of
 * the trace is here and names its session, which no other span changes. With a mapping only the
 * first key of the mapping is so final: that key on another span comes before any other id.
 */
function tracesToSettle(
  analyzed: readonly DecodedSpan[],
  derived: readonly ParsedTraceEvent[],
  rows: readonly SpanSession[],
  mapped: boolean,
): string[] {
  const roots = new Set(analyzed.filter((span) => !span.parentSpanId).map((span) => span.spanId));
  const named = new Set<string>();
  const traces = new Set<string>();
  for (const { type, traceId, spanId, payload } of derived) {
    if (type !== AGENT_RUN_EVENT_TYPE || !traceId) continue;
    const final = mapped ? payload.session_key_rank === 0 : payload.has_session === true;
    if (!final) traces.add(traceId);
    else if (spanId && roots.has(spanId)) named.add(traceId);
  }
  const analyzedTraces = new Set(analyzed.map((span) => span.traceId));
  for (const { traceId, sessionId } of rows)
    if (sessionId && analyzedTraces.has(traceId)) traces.add(traceId);
  return [...traces].filter((traceId) => !named.has(traceId));
}

async function settleSessions(
  request: SettleRequest,
  context: Pick<TraceAnalysisContext, "projectId" | "organization" | "endpoint">,
  deps: Pick<TraceAnalysisDeps, "traceTurns" | "settleRunSessions" | "logError" | "captureFailure">,
): Promise<boolean> {
  if (request.traceIds.length === 0 || !deps.traceTurns || !deps.settleRunSessions) return true;
  try {
    const changed = await deps.settleRunSessions(context.projectId, request);
    await scheduleTraceTurnBuild(deps.traceTurns, {
      ...context,
      eventTypes: [AGENT_RUN_EVENT_TYPE],
      accepted: changed,
      logError: deps.logError,
    });
    return true;
  } catch (err) {
    deps.logError("run session lookup failed", err, { project_id: context.projectId });
    deps.captureFailure(err);
    return false;
  }
}
