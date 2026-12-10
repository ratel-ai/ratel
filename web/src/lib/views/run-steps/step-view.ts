import type { RunStepKind, StoredRunStep } from "@/lib/readings/trace-signals/run-steps/types";

/**
 * One stored step as Tasks › By steps and Agent health print it. Apart from the page's model, so
 * the MCP App view that draws a step carries nothing of the diagram. Pure.
 */

/** What each kind of step reads as, as the Traces view says it. */
export const RUN_STEP_KIND_LABEL: Readonly<Record<RunStepKind, string>> = {
  model: "Model call",
  tool: "Tool call",
  search: "Search",
  agent: "Agent step",
  step: "Step",
  other: "Other steps",
};

export interface RunStepView {
  key: string;
  kind: RunStepKind;
  kindLabel: string;
  label: string;
  calls: number;
  failures: number;
  /** Failures over calls; null without a call. */
  failureShare: number | null;
  retries: number;
  medianMs: number;
  /**
   * Its own time, less the steps inside it, when that differs from the total by a tenth or more
   * (an agent's root encloses its calls); null otherwise or on an older reading.
   */
  ownMs: number | null;
}

export function stepView(step: StoredRunStep): RunStepView {
  return {
    key: step.key,
    kind: step.kind,
    kindLabel: RUN_STEP_KIND_LABEL[step.kind],
    label: step.label,
    calls: step.calls,
    failures: step.failed,
    failureShare: step.calls ? step.failed / step.calls : null,
    retries: step.retries,
    medianMs: step.medianMs,
    ownMs: ownTime(step),
  };
}

/** Own time differs enough from the total to be worth saying. */
const OWN_TIME_GAP = 0.1;

function ownTime(step: StoredRunStep): number | null {
  const own = step.medianOwnMs;
  if (own === undefined || step.medianMs <= 0) return null;
  return step.medianMs - own >= step.medianMs * OWN_TIME_GAP ? own : null;
}
