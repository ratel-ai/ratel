import {
  OTHER_STEP,
  type StoredRunStep,
  type StoredRunSteps,
} from "@/lib/readings/trace-signals/run-steps/types";

/**
 * The steps Agent health names for a project with no tool call: the ones that fail and the ones
 * that take the longest, picked from the stored run steps (ADR-0020). It ranks and leaves out; it
 * counts nothing again, so each figure is the one Tasks › By steps shows. Pure.
 */

/** Steps each list names; Tasks › By steps has them all. */
export const STEPS_NAMED = 5;

export interface StepHighlights {
  /** Traces the steps were read from, one per run. */
  runs: number;
  /** Distinct steps inside those runs, the run's own span left out. */
  steps: number;
  /** The window had more spans than one reading reads: the newest were read. */
  truncated: boolean;
  /** Steps with a failed call, most failed calls first. */
  failed: StoredRunStep[];
  /** Steps by their own typical time, slowest first. Empty when there is nothing to compare. */
  slow: StoredRunStep[];
}

export function stepHighlights(stored: StoredRunSteps): StepHighlights {
  // The run's own span is the run: its failures are Completed's, its time is the whole run's.
  const inside = stored.steps.filter((step) => !isRunSpan(step));
  const timed = inside.filter((step) => step.key !== OTHER_STEP && ownMs(step) > 0);
  return {
    runs: stored.runs,
    steps: inside.length,
    truncated: stored.truncated === true,
    failed: inside
      .filter((step) => step.failed > 0)
      .sort((a, b) => b.failed - a.failed || failShare(b) - failShare(a))
      .slice(0, STEPS_NAMED),
    // One step alone is not slower than anything: it would only say the run's time again.
    slow:
      timed.length < 2
        ? []
        : timed.sort((a, b) => ownMs(b) - ownMs(a) || b.calls - a.calls).slice(0, STEPS_NAMED),
  };
}

/** Every call of it was the top-level span of its trace. */
function isRunSpan(step: StoredRunStep): boolean {
  return step.calls > 0 && step.rootCalls === step.calls;
}

/** Its time less the steps inside it: a step that only waits for others is not the slow one. */
function ownMs(step: StoredRunStep): number {
  return step.medianOwnMs ?? step.medianMs;
}

function failShare(step: StoredRunStep): number {
  return step.calls > 0 ? step.failed / step.calls : 0;
}
