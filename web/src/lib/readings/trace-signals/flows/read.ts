import { getConfig } from "@/config";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import type { FlagConfig } from "@/lib/platform/experimental-features";
import { flowsOn } from "@/lib/platform/flows-flag";
import { foldFlows } from "@/lib/readings/trace-signals/flows/fold";
import { type FlowsDb, loadFlowSpans } from "@/lib/readings/trace-signals/flows/query";
import type { StoredFlows } from "@/lib/readings/trace-signals/flows/types";

/**
 * The flows reading a signal run stores (RAT-1787), behind `flows`. The compute job calls
 * {@link flowsEnabled} first and {@link readFlows} only with the flag on.
 */

/** Whether `flows` is on for the project (and its organization, when known). Never throws. */
export function flowsEnabled(
  projectId: string,
  organizationId: string | undefined,
  config: FlagConfig = getConfig(),
): Promise<boolean> {
  return flowsOn(organizationId ? { projectId, organizationId } : { projectId }, { config });
}

/** The window's spans folded into flows. Throws on a failed read; the caller keeps the run. */
export async function readFlows(
  projectId: string,
  window: { start: Date; end: Date },
  db?: FlowsDb,
): Promise<StoredFlows> {
  return withFeatureSpan(
    "flows",
    "read",
    async (span) => {
      const page = await loadFlowSpans(projectId, window, db);
      const flows = foldFlows(page.spans);
      span.setAttribute("flows.spans", page.spans.length);
      span.setAttribute("flows.runs", flows.runs);
      span.setAttribute("flows.truncated", page.truncated);
      return page.truncated ? { ...flows, truncated: true } : flows;
    },
    { attributes: { "project.id": projectId } },
  );
}
