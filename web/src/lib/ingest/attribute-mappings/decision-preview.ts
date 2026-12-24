import { type DecisionSpan, type FoundDecision, numberOf } from "@/lib/ingest/decisions/decision";
import { mappedDecisions } from "@/lib/ingest/decisions/mapped";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { decisionSpans, recentTraces, toolCallsOf } from "./clickhouse-reads";
import { type DecisionField, type DecisionMapping, decisionKeys, evidenceKeys } from "./decision";
import { PREVIEW_DAYS, PREVIEW_LIMITS, type PreviewOptions } from "./preview";

/**
 * What a decision mapping would show, read from the spans a project stored in the last days. It
 * runs the same reader as the session replay, so the preview is the result. Counts only: no value
 * leaves this module. It reads, and changes nothing. Bounded as the preview of a session key.
 */

export interface DecisionPreviewKey {
  field: DecisionField;
  key: string;
  traces: number;
  /** Of the traces read, in [0, 1]. */
  share: number;
}

export type DecisionPreviewWarningCode =
  | "key_not_seen"
  | "unreadable_values"
  | "no_step"
  | "counts_disagree"
  | "tool_not_called"
  | "tool_called_often"
  | "no_position"
  | "not_checked";

export interface DecisionPreviewWarning {
  code: DecisionPreviewWarningCode;
  message: string;
}

export interface DecisionPreview {
  window: { from: string; to: string };
  tracesRead: number;
  /** The window holds more traces or spans than were read. */
  sampled: boolean;
  keys: DecisionPreviewKey[];
  decisions: {
    /** Traces that would show the step. */
    traces: number;
    share: number;
    steps: number;
    applied: number;
    skipped: number;
    timeout: number;
    error: number;
    /** The trace does not say how it ended. */
    unknown: number;
  };
  positions: {
    /** On a span of its own. */
    ownTime: number;
    /** After one call of the named tool, or after the step that has the keys. */
    afterTool: number;
    /** The trace leaves it open, and Ratel chooses one. */
    chosen: number;
  };
  warnings: DecisionPreviewWarning[];
}

export interface PreviewSample {
  traces: number;
  sampled: boolean;
  /** The spans that have a key of the mapping. */
  spans: readonly DecisionSpan[];
  /** Calls of the named tool, by trace. */
  toolCalls: ReadonlyMap<string, number>;
}

const SIGNALS: ReadonlySet<DecisionField> = new Set(["skipped", "timeout", "error"]);

export async function previewDecisionMapping(
  projectId: string,
  mapping: DecisionMapping,
  { now = new Date(), limits: over }: PreviewOptions = {},
): Promise<DecisionPreview> {
  const limits = { ...PREVIEW_LIMITS, ...over };
  const from = new Date(now.getTime() - PREVIEW_DAYS * 86_400_000);
  const client = await telemetryReadClient();
  const { traces, more } = await recentTraces(client, projectId, { from, to: now }, limits);
  const spans = await decisionSpans(
    client,
    projectId,
    traces,
    evidenceKeys([mapping]),
    [...decisionKeys(mapping).map(({ key }) => key), "ratel.decision.name", "gen_ai.agent.name"],
    limits.spans + 1,
  );
  const toolCalls = mapping.afterTool
    ? await toolCallsOf(client, projectId, traces, mapping.afterTool)
    : new Map<string, number>();
  return {
    window: { from: from.toISOString(), to: now.toISOString() },
    ...summarizeDecisionPreview(mapping, {
      traces: traces.length,
      sampled: more || spans.length > limits.spans,
      spans: spans.slice(0, limits.spans),
      toolCalls,
    }),
  };
}

/** The figures and the warnings of a sample. Pure. */
export function summarizeDecisionPreview(
  mapping: DecisionMapping,
  { traces, sampled, spans, toolCalls }: PreviewSample,
): Omit<DecisionPreview, "window"> {
  const having = (key: string) => spans.filter((span) => span.attributes[key] !== undefined);
  const mapped = decisionKeys(mapping);
  const keys = mapped.map(({ field, key }): DecisionPreviewKey => {
    const n = new Set(having(key).map((span) => span.traceId)).size;
    return { field, key, traces: n, share: share(n, traces) };
  });
  const found = mappedDecisions(spans, mapping);
  const ended = (outcome: FoundDecision["decision"]["outcome"]) =>
    found.filter((item) => item.decision.outcome === outcome).length;
  const shown = new Set(found.map((item) => item.traceId)).size;
  const onRoot = found.filter(({ timing }) => !timing.reported && timing.carrier === "run");
  const callsOf = (item: FoundDecision) => toolCalls.get(item.traceId) ?? 0;
  const notCalled = onRoot.filter((item) => callsOf(item) === 0).length;
  const calledOften = onRoot.filter((item) => callsOf(item) > 1).length;
  const ownTime = found.filter((item) => item.timing.reported).length;

  const warnings: DecisionPreviewWarning[] = [];
  const warn = (code: DecisionPreviewWarningCode, message: string) =>
    warnings.push({ code, message });
  for (const { key } of keys.filter((item) => item.traces === 0))
    warn(
      "key_not_seen",
      `No stored span of the last ${PREVIEW_DAYS} days has the key ${key}. Make sure that the name is correct and that the spans carry it.`,
    );
  for (const { field, key } of mapped) {
    const bad = having(key).filter((span) => !readable(field, span.attributes[key])).length;
    if (bad > 0)
      warn(
        "unreadable_values",
        `${bad === 1 ? "1 span has" : `${bad} spans have`} a value of ${key} that is not a number${SIGNALS.has(field) ? " or true or false" : ""}. Ratel shows it as not sent.`,
      );
  }
  if (found.length === 0 && spans.length > 0)
    warn(
      "no_step",
      "The keys are on stored spans, but no trace would show the step: each one has no count and no signal above 0.",
    );
  const odd = found.filter((item) => item.decision.notes.includes("counts_disagree")).length;
  if (odd > 0)
    warn(
      "counts_disagree",
      `In ${odd} of ${found.length} decisions the counts do not add up. Make sure that each field has the correct key.`,
    );
  if (onRoot.length > 0 && mapping.afterTool === null)
    warn(
      "no_position",
      `${counted(onRoot.length, "has no start in the trace", "have no start in the trace")}. Without a tool to follow, the step goes at the end of its turn.`,
    );
  else if (notCalled > 0)
    warn(
      "tool_not_called",
      `${counted(notCalled, "is in a trace that does not call", "are in a trace that does not call")} ${mapping.afterTool}. There the step goes at the end of its turn.`,
    );
  if (mapping.afterTool !== null && calledOften > 0)
    warn(
      "tool_called_often",
      `${counted(calledOften, "is in a trace that calls", "are in a trace that calls")} ${mapping.afterTool} more than one time. There the step goes after the last call.`,
    );
  const chosen = mapping.afterTool === null ? onRoot.length : notCalled + calledOften;
  return {
    tracesRead: traces,
    sampled,
    keys,
    decisions: {
      traces: shown,
      share: share(shown, traces),
      steps: found.length,
      applied: ended("applied"),
      skipped: ended("skipped"),
      timeout: ended("timeout"),
      error: ended("error"),
      unknown: ended(null),
    },
    positions: { ownTime, afterTool: found.length - ownTime - chosen, chosen },
    warnings,
  };
}

/** "1 decision is in a trace", "4 decisions are in a trace". */
function counted(n: number, one: string, many: string): string {
  return n === 1 ? `1 decision ${one}` : `${n} decisions ${many}`;
}

function readable(field: DecisionField, value: unknown): boolean {
  if (
    SIGNALS.has(field) &&
    (typeof value === "boolean" || /^\s*(true|false)\s*$/i.test(`${value}`))
  )
    return true;
  return numberOf(value) !== null;
}

/** `part / whole` with two decimals, and 0 for nothing. */
function share(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part / whole) * 100) / 100;
}
