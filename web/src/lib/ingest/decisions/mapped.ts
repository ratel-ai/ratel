import type { DecisionField, DecisionMapping } from "@/lib/ingest/attribute-mappings/decision";
import { isDecisionSpan, stepKind } from "@/lib/ingest/otlp/step-kind";
import {
  countOf,
  type DecisionOutcome,
  type DecisionSpan,
  type FoundDecision,
  numberOf,
  type RawCounts,
  settleCounts,
  timingOf,
} from "./decision";

/**
 * The decisions a project sends under its own names (ADR-0026, `attribute-mappings/decision.ts`).
 * Two shapes are read: a span of its own, and keys on the run's root. The second has no start.
 */

interface Candidate {
  found: FoundDecision;
  carrier: "own" | "step" | "run";
  /** The values it was read from, to see a copy of the root's. */
  values: string;
}

/** The decisions of one mapping in the spans, each trace read alone. */
export function mappedDecisions(
  spans: readonly DecisionSpan[],
  mapping: DecisionMapping,
): FoundDecision[] {
  const byTrace = new Map<string, Candidate[]>();
  for (const span of spans) {
    if (isDecisionSpan(span.attributes)) continue;
    const candidate = candidateOf(span, mapping);
    if (!candidate) continue;
    const list = byTrace.get(span.traceId);
    if (list) list.push(candidate);
    else byTrace.set(span.traceId, [candidate]);
  }
  return [...byTrace.values()].flatMap((list) => oneStory(list).map(({ found }) => found));
}

/**
 * A run can say the same decision more than once. A root that sums the decisions below it gives
 * way to them. When several spans repeat the root's values, an instrumentation copied them down,
 * and the root is the one that counts.
 */
function oneStory(candidates: readonly Candidate[]): Candidate[] {
  const run = candidates.find((item) => item.carrier === "run");
  const below = candidates.filter((item) => item.carrier !== "run");
  if (!run) return below;
  const copies = below.filter((item) => item.values === run.values);
  const rest = copies.length > 1 ? below.filter((item) => !copies.includes(item)) : below;
  return rest.length > 0 ? rest : [run];
}

function candidateOf(span: DecisionSpan, mapping: DecisionMapping): Candidate | null {
  const read = (field: DecisionField): unknown => {
    const key = mapping.fields[field];
    return key === undefined ? undefined : span.attributes[key];
  };
  const raw: RawCounts = {
    input: countOf(read("input")),
    kept: countOf(read("kept")),
    removed: countOf(read("removed")),
    unsure: countOf(read("unsure")),
  };
  const signals = {
    error: signalOf(read("error")),
    timeout: signalOf(read("timeout")),
    skipped: signalOf(read("skipped")),
  };
  const raised = (["error", "timeout", "skipped"] as const).find((name) => signals[name]) ?? null;
  const hasCount = Object.values(raw).some((count) => count !== null);
  if (!hasCount && !raised) return null;

  const kind = stepKind(span);
  // A named step that is not the root: the span is the decision.
  const isOwnSpan = kind === "step" && span.parentSpanId !== null;
  const outcome = outcomeOf(raw, signals, raised);
  const { notes, ...counts } = settleCounts(raw);
  const durationMs = numberOf(read("duration_ms"));
  const timing = timingOf(span, isOwnSpan, {
    durationMs: durationMs !== null && durationMs >= 0 ? durationMs : null,
    afterTool: mapping.afterTool,
  });
  return {
    carrier: timing.reported ? "own" : timing.carrier,
    values: JSON.stringify([raw, signals]),
    found: {
      traceId: span.traceId,
      spanId: span.spanId,
      timing,
      decision: {
        name: mapping.name,
        outcome,
        ...counts,
        threshold: numberOf(read("threshold")),
        model: isOwnSpan ? span.model : null,
        items: [],
        notes: outcome === "applied" && raised ? [...notes, "also_ended_badly"] : notes,
      },
    },
  };
}

/**
 * A removed item proves that the decision was applied. Without one, a raised signal says how it
 * ended, and "applied" needs all three signals to be there and not raised.
 */
function outcomeOf(
  raw: RawCounts,
  signals: Record<"error" | "timeout" | "skipped", boolean | null>,
  raised: DecisionOutcome | null,
): DecisionOutcome | null {
  if ((raw.removed ?? 0) > 0) return "applied";
  if (raised) return raised;
  return Object.values(signals).every((signal) => signal === false) ? "applied" : null;
}

/** A boolean, or how many times it happened; null when it was not sent or is neither. */
function signalOf(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && /^\s*(true|false)\s*$/i.test(value))
    return value.trim().toLowerCase() === "true";
  const count = countOf(value);
  return count === null ? null : count > 0;
}
