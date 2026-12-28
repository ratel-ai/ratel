import { isInvokeSpan } from "@/lib/ingest/otlp/agent-run-span";

/**
 * Which span tells how a run ended when its parent span was not received, for example the HTTP
 * request span above the agent. `clickhouse/queries.ts` (`representatives`) has the same rule in
 * SQL; `run-details.integration.test.ts` and `v2/run-summary.test.ts` test it. Pure.
 */

/** The run spans of the Vercel AI SDK: one per `streamText` or `generateText`, its steps under it. */
export const AI_SDK_RUN_SPANS = [
  "ai.streamText",
  "ai.generateText",
  "ai.streamObject",
  "ai.generateObject",
] as const;
const AI_SDK_RUNS: ReadonlySet<string> = new Set(AI_SDK_RUN_SPANS);

interface TopSpanFields {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  attributes: Readonly<Record<string, unknown>>;
}

/** The span that was not received, by the run's first span that names it. */
export interface MissingParent {
  spanId: string;
  firstSpanName: string;
}

/** The parent that a run without a top-level span misses; undefined when it has one. `ordered` by start. */
export function missingParentOf(ordered: readonly TopSpanFields[]): MissingParent | undefined {
  if (ordered.some((span) => span.parentSpanId === null)) return undefined;
  const first = orphansOf(ordered)[0];
  return first?.parentSpanId
    ? { spanId: first.parentSpanId, firstSpanName: first.name }
    : undefined;
}

/**
 * The agent's own span at the top of a run without a top-level span. A span is sent when it ends,
 * so the agent ended. Only when one single parent is missing: with two, the agent span can be a
 * sub-agent's, which ends before the run above it.
 */
export function topAgentSpan<T extends TopSpanFields>(ordered: readonly T[]): T | undefined {
  if (ordered.some((span) => span.parentSpanId === null)) return undefined;
  const orphans = orphansOf(ordered);
  if (new Set(orphans.map((span) => span.parentSpanId)).size !== 1) return undefined;
  return orphans.find((span) => AI_SDK_RUNS.has(span.name) || isInvokeSpan(span.attributes));
}

function orphansOf<T extends TopSpanFields>(spans: readonly T[]): T[] {
  const received = new Set(spans.map((span) => span.spanId));
  return spans.filter((span) => span.parentSpanId !== null && !received.has(span.parentSpanId));
}
