import { formatCostUsd, formatCount } from "@/lib/synthesis/traces/format";
import type { TraceAggregateSummary } from "@/lib/synthesis/traces/queries";

/**
 * The project agent's briefing at the top of the Overview's conversation: one sentence on the
 * window's runs (how many, against the window before, how many failed, what they cost). Read from
 * what the page already loaded; no model writes it. Null without runs in the window. Pure.
 */

/** A change smaller than this, in percent, is "as many". */
const SAME_PERCENT = 1;
/** Fewer runs than this in the window before, and a change says nothing. */
const COMPARE_MIN_RUNS = 20;

export function overviewBriefing(input: {
  window: number;
  traces: TraceAggregateSummary | null;
  previous: TraceAggregateSummary | null;
}): string | null {
  const { window, traces, previous } = input;
  if (!traces || traces.count === 0) return null;
  const sentences = [
    `${formatCount(traces.count, "run")} in the last ${window} days${change(traces.count, previous?.count, window)}.`,
    traces.errorCount === 0
      ? "None failed."
      : `${formatCount(traces.errorCount)} failed (${percent(traces.errorCount / traces.count)}).`,
  ];
  if (traces.costUsd > 0) sentences.push(`They cost ${formatCostUsd(traces.costUsd)}.`);
  return sentences.join(" ");
}

function change(now: number, before: number | undefined, window: number): string {
  if (!before || before < COMPARE_MIN_RUNS) return "";
  const delta = Math.round(((now - before) / before) * 100);
  if (Math.abs(delta) < SAME_PERCENT) return `, as many as the ${window} days before`;
  return `, ${Math.abs(delta)}% ${delta > 0 ? "more" : "fewer"} than the ${window} days before`;
}

function percent(share: number): string {
  return `${(Math.round(share * 1000) / 10).toFixed(1)}%`;
}
