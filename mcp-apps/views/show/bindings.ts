import type { ViewBindings } from "../../shell/types";

/**
 * PROTOTYPE: the one card of the `show` tool (web/src/lib/mcp/show/show.ts). Blocks one under the
 * other, each as tall as its content; a dashboard and a run open full screen on a click.
 */
const view: ViewBindings = {
  title: "Ratel card",
  description: "A small card of Ratel figures: numbers, a chart, a table, a run, agent health or a dashboard.",
  bindings: [{ tool: "show", config: {} }],
};

export default view;
