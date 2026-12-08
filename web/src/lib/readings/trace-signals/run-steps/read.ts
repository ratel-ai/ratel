import { getConfig } from "@/config";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import type { FlagConfig } from "@/lib/platform/experimental-features";
import { runStepsOn } from "@/lib/platform/run-steps-flag";
import { foldRunSteps } from "@/lib/readings/trace-signals/run-steps/fold";
import { loadStepSpans, type StepsDb } from "@/lib/readings/trace-signals/run-steps/query";
import type { StoredRunSteps } from "@/lib/readings/trace-signals/run-steps/types";

/**
 * The run-steps reading a signal run stores (ADR-0020), behind `runSteps`. The compute job calls
 * {@link runStepsEnabled} first and {@link readRunSteps} only with the flag on.
 */

/** Whether `runSteps` is on for the project (and its organization, when known). Never throws. */
export function runStepsEnabled(
  projectId: string,
  organizationId: string | undefined,
  config: FlagConfig = getConfig(),
): Promise<boolean> {
  return runStepsOn(organizationId ? { projectId, organizationId } : { projectId }, { config });
}

/** The window's spans folded into step sequences. Throws on a failed read; the caller keeps the run. */
export async function readRunSteps(
  projectId: string,
  window: { start: Date; end: Date },
  db?: StepsDb,
): Promise<StoredRunSteps> {
  return withFeatureSpan(
    "run_steps",
    "read",
    async (span) => {
      const page = await loadStepSpans(projectId, window, db);
      const flows = foldRunSteps(page.spans);
      span.setAttribute("run_steps.spans", page.spans.length);
      span.setAttribute("run_steps.runs", flows.runs);
      span.setAttribute("run_steps.truncated", page.truncated);
      return page.truncated ? { ...flows, truncated: true } : flows;
    },
    { attributes: { "project.id": projectId } },
  );
}
