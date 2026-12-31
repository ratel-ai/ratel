import type { ViewBindings } from "../../shell/types";

/**
 * The card of the `show` tool (web/src/lib/mcp/operations/show.ts): its blocks one under the
 * other, each as tall as its content; a dashboard and a run open full screen on a click.
 */
const view: ViewBindings = {
  title: "Ratel card",
  description:
    "A small card of Ratel figures: numbers, a chart, a table, a run, agent health, a dashboard, the open Needs you cards or the evals of an MCP server.",
  // A dashboard block opens full screen in the console's dashboard grid, and charts and tables
  // are the console's WidgetBody.
  // 870 while a card has two looks, the deck with the press of its ring: measure it again when
  // `cardDeck` and the plain look go.
  budgetKb: 870,
  bindings: [{ tool: "show", config: {} }],
};

export default view;
