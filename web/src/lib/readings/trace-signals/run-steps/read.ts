import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import { foldRunSteps } from "@/lib/readings/trace-signals/run-steps/fold";
import { loadStepSpans, type StepsDb } from "@/lib/readings/trace-signals/run-steps/query";
import type { StoredRunSteps } from "@/lib/readings/trace-signals/run-steps/types";

/** The run-steps reading a signal run stores (ADR-0020). */

/** The window's spans folded into step sequences. Throws on a failed read; the caller keeps the run. */
export async function readRunSteps(
  projectId: string,
  window: { start: Date; end: Date },
  /** Unused: the spans are read from ClickHouse. Callers outside the readings still pass one. */
  _db?: StepsDb,
): Promise<StoredRunSteps> {
  return withFeatureSpan(
    "run_steps",
    "read",
    async (span) => {
      const page = await loadStepSpans(projectId, window);
      const flows = foldRunSteps(page.spans);
      span.setAttribute("run_steps.spans", page.spans.length);
      span.setAttribute("run_steps.runs", flows.runs);
      span.setAttribute("run_steps.truncated", page.truncated);
      return page.truncated ? { ...flows, truncated: true } : flows;
    },
    { attributes: { "project.id": projectId } },
  );
}
