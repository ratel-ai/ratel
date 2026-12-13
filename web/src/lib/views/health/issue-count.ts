import type { HealthPageModel } from "@/lib/readings/trace-signals/view";
import { pageGap, signalsForGap } from "@/lib/views/health/data-gaps-model";
import { issueRows } from "@/lib/views/health/issue-rows";
import { chainFolding } from "@/lib/views/health/workflows-view";

/**
 * How many issues a reading has, as Agent health counts its Issues rows (FCI-41): the rows
 * `issueRows` makes from the open signals a gap in the data leaves (`signalsForGap`), grouped by
 * kind, with the chains inside one task folded into a row of their own (`chainFolding`). Too-early
 * signals and the issues the plan hides are not counted. The Overview's "Problems found" and
 * Agent health's "N issues" both read this number.
 */
export function issueGroupCount(model: Pick<HealthPageModel, "signals" | "workflows">): number {
  return issueRows({
    // Only the rows' links read the project; the count does not.
    projectId: "",
    signals: signalsForGap(model.signals, pageGap(model)),
    tooEarly: [],
    folding: chainFolding(model.workflows),
    tasks: [],
    fixes: null,
    score: null,
  }).length;
}
