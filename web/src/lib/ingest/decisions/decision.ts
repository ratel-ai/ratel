import type { DecisionMapping } from "@/lib/ingest/attribute-mappings/decision";
import { RATEL_DECISION } from "@/lib/ingest/otlp/constants";
import { isDecisionSpan, stepKind } from "@/lib/ingest/otlp/step-kind";
import { mappedDecisions } from "./mapped";

/**
 * A decision of the agent over a list of items: a relevance filter, a rerank with a cut-off, a
 * guardrail. Read from the stored spans of a trace, so a change of the reader applies to the
 * stored traces too. Pure, and safe in the browser.
 *
 * - What the span did not send, or sent in a form that is not a count, is null and never 0.
 * - Unsure items are a part of the kept ones: the agent let them through.
 * - A decision has a time only on a span of its own. On the run's root or on another step's span,
 *   its start is not known, and nothing here invents one.
 */

export type DecisionOutcome = "applied" | "skipped" | "timeout" | "error";
export type DecisionVerdict = "keep" | "remove" | "unsure";

/** What the numbers needed to be read, for the inspector to say. */
export type DecisionNote =
  /** Came in less removed: the span sent no kept count. */
  | "kept_worked_out"
  /** Came in less kept: the span sent no removed count. */
  | "removed_worked_out"
  /** Kept, removed and unsure add up to what came in, so the kept count had left the unsure out. */
  | "unsure_counted_apart"
  /** The counts cannot all be right. They are shown as sent. */
  | "counts_disagree"
  /** Items were removed, and the trace also reports a run that was skipped, timed out or failed. */
  | "also_ended_badly";

export interface DecisionItem {
  /** The sender's own id of the item, never its text. */
  id: string;
  verdict: DecisionVerdict | null;
  /** In [0, 1]. */
  probability: number | null;
}

export interface Decision {
  name: string;
  /** Null when the span does not say how the decision ended. */
  outcome: DecisionOutcome | null;
  input: number | null;
  /** The unsure items included. */
  kept: number | null;
  removed: number | null;
  unsure: number | null;
  threshold: number | null;
  model: string | null;
  items: DecisionItem[];
  notes: DecisionNote[];
}

export type DecisionTiming =
  | {
      reported: true;
      startedAt: Date;
      durationMs: number;
      /** The tool call the decision ran inside, or null. */
      insideTool: string | null;
    }
  | {
      reported: false;
      /** How long it took, when the span says so; its start is still unknown. */
      durationMs: number | null;
      /** What the attributes were on: the run's root or agent span, or one step's span. */
      carrier: "run" | "step";
      carrierStartedAt: Date;
      /** The tool it follows, when the project named one. */
      afterTool: string | null;
    };

export interface FoundDecision {
  traceId: string;
  spanId: string;
  decision: Decision;
  timing: DecisionTiming;
}

/** What the reader needs of an `otel_spans` row. */
export interface DecisionSpan {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  spanClass: string;
  operationName: string | null;
  startedAt: Date;
  durationMs: number;
  statusCode: number;
  model: string | null;
  /** The tool of the parent span, when the parent is a tool call. */
  parentTool: string | null;
  attributes: Readonly<Record<string, unknown>>;
  events: readonly { name: string; attributes: Readonly<Record<string, unknown>> }[] | null;
}

/** The items of one decision that are read. */
export const MAX_DECISION_ITEMS = 100;
const MAX_TEXT = 200;
const STATUS_ERROR = 2;
const OUTCOMES: ReadonlySet<string> = new Set(["applied", "skipped", "timeout", "error"]);
const VERDICTS: ReadonlySet<string> = new Set(["keep", "remove", "unsure"]);

export { isDecisionSpan };

/**
 * The decisions that these spans hold, in start order: the ones under `ratel.decision.*`, and the
 * ones the project named its own keys for (ADR-0026).
 */
export function findDecisions(
  spans: readonly DecisionSpan[],
  mappings: readonly DecisionMapping[] = [],
): FoundDecision[] {
  return [
    ...spans.filter((span) => isDecisionSpan(span.attributes)).map(standardDecision),
    ...mappings.flatMap((mapping) => mappedDecisions(spans, mapping)),
  ].sort((a, b) => startOf(a.timing) - startOf(b.timing));
}

export interface RawCounts {
  input: number | null;
  kept: number | null;
  removed: number | null;
  unsure: number | null;
}

/**
 * The counts, with the ones that the others prove. Each item that came in was kept or removed, so
 * what came in and one of the two give the other.
 */
export function settleCounts(raw: RawCounts): RawCounts & { notes: DecisionNote[] } {
  const settled = provenCounts(raw);
  // Unsure items are a part of the kept ones.
  return (settled.unsure ?? 0) > (settled.kept ?? Number.POSITIVE_INFINITY)
    ? { ...raw, notes: ["counts_disagree"] }
    : settled;
}

function provenCounts(raw: RawCounts): RawCounts & { notes: DecisionNote[] } {
  const { input, kept, removed, unsure } = raw;
  const asSent = (note: DecisionNote) => ({ ...raw, notes: [note] });
  if (input === null) return { ...raw, notes: [] };
  if (kept !== null && removed !== null) {
    if (kept + removed === input) return { ...raw, notes: [] };
    if (unsure !== null && kept + removed + unsure === input)
      return { ...raw, kept: kept + unsure, notes: ["unsure_counted_apart"] };
    return asSent("counts_disagree");
  }
  if ((kept ?? 0) > input || (removed ?? 0) > input) return asSent("counts_disagree");
  if (removed !== null) return { ...raw, kept: input - removed, notes: ["kept_worked_out"] };
  // A kept count alone may have left the unsure items out, so it proves nothing beside them.
  if (kept !== null && !unsure)
    return { ...raw, removed: input - kept, notes: ["removed_worked_out"] };
  return { ...raw, notes: [] };
}

/** A count: a whole number from 0, or the same as text. Anything else is absent. */
export function countOf(value: unknown): number | null {
  const n = numberOf(value);
  return n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function numberOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !/^\s*-?\d+(\.\d+)?\s*$/.test(value)) return null;
  return Number(value);
}

/** Where a span puts its decision in time: a span of its own has a start, any other does not. */
export function timingOf(
  span: DecisionSpan,
  isOwnSpan: boolean,
  reported: { durationMs: number | null; afterTool: string | null },
): DecisionTiming {
  if (isOwnSpan)
    return {
      reported: true,
      startedAt: span.startedAt,
      durationMs: Math.max(0, span.durationMs),
      insideTool: span.parentTool,
    };
  const kind = stepKind(span);
  return {
    reported: false,
    ...reported,
    carrier: kind === "model" || kind === "tool" || kind === "search" ? "step" : "run",
    carrierStartedAt: span.startedAt,
  };
}

function standardDecision(span: DecisionSpan): FoundDecision {
  const { attributes } = span;
  const isOwnSpan = stepKind(span) === "decision";
  const raw: RawCounts = {
    input: countOf(attributes[RATEL_DECISION.inputCount]),
    kept: countOf(attributes[RATEL_DECISION.keptCount]),
    removed: countOf(attributes[RATEL_DECISION.removedCount]),
    unsure: countOf(attributes[RATEL_DECISION.unsureCount]),
  };
  const outcome =
    oneOf<DecisionOutcome>(attributes[RATEL_DECISION.outcome], OUTCOMES) ??
    (isOwnSpan && span.statusCode === STATUS_ERROR ? "error" : null) ??
    ((raw.removed ?? 0) > 0 ? "applied" : null);
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    decision: {
      name: String(attributes[RATEL_DECISION.name]).trim().slice(0, MAX_TEXT),
      outcome,
      ...settleCounts(raw),
      threshold: numberOf(attributes[RATEL_DECISION.threshold]),
      // On another step's span, the model is that step's.
      model: isOwnSpan ? span.model : null,
      items: itemsOf(span),
    },
    timing: timingOf(span, isOwnSpan, { durationMs: null, afterTool: null }),
  };
}

function itemsOf(span: DecisionSpan): DecisionItem[] {
  return (span.events ?? [])
    .filter((event) => event.name === RATEL_DECISION.item)
    .flatMap(({ attributes }): DecisionItem[] => {
      const raw = attributes[RATEL_DECISION.itemId];
      const id = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
      if (!id) return [];
      const p = numberOf(attributes[RATEL_DECISION.itemProbability]);
      return [
        {
          id: id.slice(0, MAX_TEXT),
          verdict: oneOf<DecisionVerdict>(attributes[RATEL_DECISION.itemVerdict], VERDICTS),
          probability: p !== null && p >= 0 && p <= 1 ? p : null,
        },
      ];
    })
    .slice(0, MAX_DECISION_ITEMS);
}

function oneOf<T extends string>(value: unknown, allowed: ReadonlySet<string>): T | null {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return allowed.has(text) ? (text as T) : null;
}

function startOf(timing: DecisionTiming): number {
  return (timing.reported ? timing.startedAt : timing.carrierStartedAt).getTime();
}
