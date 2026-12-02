import type { McpAppBinding } from "@/lib/mcp/apps/types";
import type { ViewBindings } from "../../shell/types";

/**
 * One eval run as the console's run page draws it (components/console/evals/RunView.tsx): cases
 * by variants, with the output, the trials and a column for each scorer. A trial opens its
 * evals_get_trial detail in the DS Panel.
 */
export const evalRunBindings: McpAppBinding[] = [{ tool: "evals_get_run" }];

const view: ViewBindings = {
  // The DS Panel a trial opens in (base-ui Dialog and floating-ui, ~150 KB) does not fit the
  // default 490 KB: the same budget as the list view, which opens a row the same way.
  budgetKb: 630,
  title: "Eval run",
  description:
    "One eval run: a row for each case, and for each variant its output, its trials and its scorer results.",
  bindings: evalRunBindings,
};

export default view;
