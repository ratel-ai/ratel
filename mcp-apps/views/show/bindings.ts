import type { ViewBindings } from "../../shell/types";

/**
 * The card of the `show` tool (web/src/lib/mcp/operations/show.ts): its blocks one under the
 * other, each as tall as its content; a dashboard and a run open full screen on a click.
 */
const view: ViewBindings = {
  title: "Ratel card",
  description:
    "A small card of Ratel figures: numbers, a chart, a table, a run, agent health, a dashboard or the open Needs you cards.",
  // A dashboard block opens full screen in the dashboard view's own Dashboard, and charts and
  // tables are the console's WidgetBody: the dashboard view's budget (795 KB) and the blocks.
  budgetKb: 800,
  bindings: [{ tool: "show", config: {} }],
};

export default view;
