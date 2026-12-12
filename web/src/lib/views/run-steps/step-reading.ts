import type { NoToolCalls } from "@/lib/readings/trace-signals/view";
import { tasksHref } from "@/lib/views/run-steps/paths";
import { type RunStepView, stepView } from "@/lib/views/run-steps/step-view";

/**
 * The steps Agent health shows for a project whose runs call no tool (`toollessRunHealth`): the
 * failed ones and the slow ones, with the link to all of them. The page and `get_agent_health`
 * build it here, so both name the same steps with the same figures. Pure.
 */
export interface StepReading {
  /** Traces the steps were read from, over `windowDays`: the signal run's window. */
  runs: number;
  windowDays: number;
  /** Distinct steps inside the runs; 0 when the traces hold the run span alone. */
  stepCount: number;
  /** Only the newest spans of a busy window were read. */
  truncated: boolean;
  /** Steps with a failed call, most failed calls first. */
  failed: RunStepView[];
  /** Steps by their own typical time, slowest first; empty when there are fewer than two. */
  slow: RunStepView[];
  /** Tasks › By steps. */
  href: string;
}

/** Null when the reading stored no steps. */
export function stepReading(projectId: string, found: NoToolCalls): StepReading | null {
  const { steps } = found;
  if (!steps) return null;
  return {
    runs: steps.runs,
    windowDays: found.stepsWindowDays,
    stepCount: steps.steps,
    truncated: steps.truncated,
    failed: steps.failed.map(stepView),
    slow: steps.slow.map(stepView),
    href: tasksHref(projectId, "steps"),
  };
}
