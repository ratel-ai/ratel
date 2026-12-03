import type { McpAppBinding } from "@/lib/mcp/apps/types";
import type { ViewBindings } from "../../shell/types";

/**
 * An eval run against the pinned baseline (or another run): the verdict, the cases that got worse,
 * better or stayed the same, and each scorer's totals in both runs.
 */
export const evalCompareBindings: McpAppBinding[] = [{ tool: "evals_compare" }];

const view: ViewBindings = {
  title: "Eval run against baseline",
  description:
    "An eval run against its baseline: the verdict, the cases that got worse, better or stayed the same, and each scorer in both runs.",
  bindings: evalCompareBindings,
};

export default view;
