import type { ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ingest/trace-events/turns-schedule";
import { agentRunName, isAgentRunSpan } from "./agent-run-span";
import { attrString } from "./anyvalue";
import { indexSpans, resolveUp, sessionOfSpan, USER_KEYS } from "./attr-resolve";
import { promptOf } from "./prompt-text";
import { plausibleOccurredAt } from "./reconstruct";
import { type ReportedOutcome, reportedOutcomeOf } from "./reported-outcome";
import type { DecodedSpan } from "./types";

/**
 * One `agent_run` ledger row per run (RC-742): an `invoke_*` root span, or a
 * span marked as the outermost invocation (`agent-run-span.ts`). A run that
 * calls no tool makes a turn this way. Ratel's own backend jobs export this
 * shape (`lib/platform/agent-run.ts`): one `invoke_agent <job kind>` root with
 * the job's ask, and its `chat` model calls as children. Only tool and search
 * rows made turns before, so these runs made none.
 *
 * A nested `invoke_agent` (a sub-agent) without the mark is part of its
 * parent's run. The row is the run's span alone: a root ends last, so its
 * children often arrive in an earlier export, and the turn is keyed by the
 * trace either way. A trace can give two rows (a run that calls a marked one
 * in another process); the turn build keeps the one that started first.
 *
 * `payload.has_session` says whether the span itself (its ancestors and
 * resource included) names the session. When it does not, the row starts with
 * the trace id, and `run-sessions.ts` gives it the session of its trace.
 * `payload.session_key_rank` is there only when a key of the project's own
 * mapping gave the session: its place in the mapping.
 *
 * The row carries the run's ask (`prompt`, the root's last user message) and
 * the agent's name; the turn's ask is read from it (`label-queries.ts`).
 * Idempotent: the client-event id is the span's own ids.
 */

export { AGENT_RUN_EVENT_TYPE };

const MAX_ID = 256;
const INT4_MAX = 2_147_483_647;
const STATUS_ERROR = 2;

/** Every run of the export as an `agent_run` row. */
export function deriveAgentRuns(
  spans: readonly DecodedSpan[],
  receivedAt?: Date,
  /** The project's own session id keys (`sessionOfSpan`). */
  sessionKeys: readonly string[] = [],
): ParsedTraceEvent[] {
  const byId = indexSpans(spans);
  return spans
    .filter((span) => span.spanId && span.traceId && isAgentRunSpan(span))
    .map((span) => agentRunRow(span, byId, receivedAt, sessionKeys));
}

/** The idempotency key of a run's row, from the ids of its span. */
export function agentRunClientEventId(span: Pick<DecodedSpan, "traceId" | "spanId">): string {
  return `otlp:agent:${span.traceId}:${span.spanId}`;
}

function agentRunRow(
  span: DecodedSpan,
  byId: ReadonlyMap<string, DecodedSpan>,
  receivedAt: Date | undefined,
  sessionKeys: readonly string[],
): ParsedTraceEvent {
  const startOk = plausibleOccurredAt(span.startUnixMs, receivedAt);
  const tookMs = startOk ? Math.max(0, Math.round(span.endUnixMs - span.startUnixMs)) : null;
  const reported = reportedOutcomeOf(span);
  const errorType = runErrorType(span, reported);
  const ask = promptOf(span.attributes);
  const agent = cutText(agentRunName(span), MAX_ID);
  const session = sessionOfSpan(span, byId, sessionKeys);
  return {
    ingestSource: "otlp",
    clientEventId: agentRunClientEventId(span),
    eventId: null,
    sourceId: cutText(attrString(span.resourceAttributes, "service.name"), MAX_ID),
    invocationId: null,
    turnId: null,
    traceId: span.traceId,
    spanId: span.spanId,
    type: AGENT_RUN_EVENT_TYPE,
    schemaVersion: 1,
    sessionId: session?.id ?? span.traceId.slice(0, MAX_ID),
    occurredAt: startOk ?? receivedAt ?? new Date(),
    toolId: null,
    skillId: null,
    query: null,
    origin: null,
    tookMs: tookMs !== null && tookMs <= INT4_MAX ? tookMs : null,
    errorMessage: errorType,
    topK: null,
    hitCount: null,
    server: null,
    searchId: null,
    correlationId: null,
    catalogVersion: null,
    harness: null,
    environment: null,
    endUserId: cutText(resolveUp(span, byId, USER_KEYS), MAX_ID),
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    payload: {
      type: AGENT_RUN_EVENT_TYPE,
      derived_from: "otlp",
      has_session: session !== undefined,
      // `run-sessions.ts` reads it: a key of the mapping on another span can come before this one.
      ...(session && session.keyRank !== null ? { session_key_rank: session.keyRank } : {}),
      ...(agent ? { agent } : {}),
      ...(ask ? { prompt: ask } : {}),
      ...(errorType ? { error_type: errorType } : {}),
      ...(reported ? { reported_outcome: reported } : {}),
      ...(tookMs !== null ? { took_ms: tookMs } : {}),
    },
    hits: [],
  };
}

function runErrorType(span: DecodedSpan, reported: ReportedOutcome | null): string | null {
  const named = attrString(span.attributes, "error.type")?.trim();
  if (named) return cutText(named, MAX_ID);
  if (span.statusCode === STATUS_ERROR) return "error";
  return reported === "failed" ? "failed" : null;
}

export {
  REPORTED_OUTCOME_KEYS,
  REPORTED_OUTCOME_WORDS,
  type ReportedOutcome,
  reportedOutcomeOf,
} from "./reported-outcome";

import { cutText } from "@/lib/platform/storable";
