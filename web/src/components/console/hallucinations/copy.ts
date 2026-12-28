import type { HallucinationGroup } from "@/lib/readings/trace-signals/hallucinations/kinds";

/** The one sentence under the page title, shared by the page and its skeleton. */
export const HALLUCINATIONS_DESCRIPTION =
  "What your agent made up: tools that don't exist, inputs that don't, answers its tools contradict, and work it said was done.";

/** Each group's color, the same in the ring and the table: categorical slots, in a fixed order. */
/** A group's ribbons, from its row to its kinds. */
export const GROUP_FILL: Record<HallucinationGroup, string> = {
  tool: "fill-chart-1",
  input: "fill-chart-3",
  answer: "fill-chart-4",
  completion: "fill-chart-5",
};

export const GROUP_COLOR: Record<HallucinationGroup, string> = {
  tool: "bg-chart-1",
  input: "bg-chart-3",
  answer: "bg-chart-4",
  completion: "bg-chart-5",
};

/** The same colors as an SVG stroke, for the ring's slices. */
export const GROUP_STROKE: Record<HallucinationGroup, string> = {
  tool: "stroke-chart-1",
  input: "stroke-chart-3",
  answer: "stroke-chart-4",
  completion: "stroke-chart-5",
};

/** Each group in one word, for the middle of the ring. */
export const GROUP_SHORT: Record<HallucinationGroup, string> = {
  tool: "Tool",
  input: "Input",
  answer: "Answer",
  completion: "Completion",
};

/**
 * A hallucination rate, as the page and the Summary say it: to one decimal
 * under 10%, "<0.1%" rather than a few rounded to nothing, "None" before the
 * reading has run or with no turn.
 */
export function formatHallucinationRate(rate: number | null): string {
  if (rate === null) return "None";
  if (rate === 0) return "0%";
  if (rate < 0.001) return "<0.1%";
  if (rate < 0.1) return `${(rate * 100).toFixed(1)}%`;
  return `${Math.round(rate * 100)}%`;
}
