import { type ToolSet, tool } from "ai";
import { z } from "zod";
import type { AgentThread } from "@/lib/agents/threads/types";
import type { AgentToolset } from "@/lib/agents/tools/toolset";
import {
  changeOverviewLayout,
  LAYOUT_REFUSALS,
  type LayoutDeps,
  type LayoutRefused,
  readOverviewLayout,
} from "@/lib/views/overview-layout/actions";
import {
  dashboardItemId,
  OVERVIEW_WIDGETS,
  WIDGET_TITLES,
} from "@/lib/views/overview-layout/domain/layout";
import { AGENT_LAYOUT_CLIENT } from "./source";

/**
 * The member's own Overview, for a run that asks from it (`overviewSetup`). The agent changes it
 * at once, with no card: a layout is the member's own and each change is an entry of its history,
 * which the member takes back with Undo. The history names the agent as the place of the change.
 */

export const READ_LAYOUT_TOOL_ID = "read_my_overview";
export const CHANGE_LAYOUT_TOOL_ID = "change_my_overview";
const TOOL_IDS: readonly string[] = [READ_LAYOUT_TOOL_ID, CHANGE_LAYOUT_TOOL_ID];

export { AGENT_LAYOUT_CLIENT } from "./source";

export type OverviewLayoutToolsContext = {
  thread: AgentThread;
  /** Counts the changes made, so the run's answer is not one more card. */
  changes: { count: number };
  deps: Pick<LayoutDeps, "store" | "offered" | "dashboardWidget">;
};

/** The toolset with the layout tools beside the others; unchanged for a run of no one member. */
export function withOverviewLayoutTools(
  toolset: AgentToolset,
  context: OverviewLayoutToolsContext,
): AgentToolset {
  const personId = context.thread.privateTo;
  if (!personId) return toolset;
  const { projectId } = context.thread;
  const deps: LayoutDeps = {
    ...context.deps,
    reader: async (asked) =>
      asked === projectId ? { kind: "person", projectId, personId, restricted: false } : null,
    source: async () => ({ kind: "mcp", client: AGENT_LAYOUT_CLIENT }),
  };
  return {
    ...toolset,
    tools: { ...toolset.tools, ...buildLayoutTools(projectId, deps, context.changes) },
    riskOf: (id) => (TOOL_IDS.includes(id) ? "read" : toolset.riskOf(id)),
  };
}

const cell = (min: number, max: number) => z.number().int().min(min).max(max).optional();

function buildLayoutTools(
  projectId: string,
  deps: LayoutDeps,
  changes: { count: number },
): ToolSet {
  return {
    [READ_LAYOUT_TOOL_ID]: tool({
      description:
        "Reads the member's own Overview layout: each widget's place on a grid of 12 columns, the revision, and the widgets the Overview offers.",
      inputSchema: z.object({}),
      async execute() {
        const read = await readOverviewLayout(projectId, deps);
        if (!read.ok) return refusal(read);
        const offered = await deps.offered(projectId);
        return {
          layout: read.layout,
          revision: read.revision,
          widgets: offered.map(({ id, min }) => ({ id, title: WIDGET_TITLES[id], min })),
        };
      },
    }),
    [CHANGE_LAYOUT_TOOL_ID]: tool({
      description:
        'Changes the member\'s own Overview at once; the member can take it back with Undo. One change per call: move (widget, x, y), resize (widget, w, h), add, remove (widget), or reset to the default. A dashboard widget is dashboardId and widgetId in place of widget. Read the layout first. Example: {"change": "move", "widget": "alerts", "x": 0, "y": 0}.',
      inputSchema: z.object({
        change: z.enum(["move", "resize", "add", "remove", "reset"]),
        widget: z.enum(OVERVIEW_WIDGETS).optional(),
        dashboardId: z.string().max(100).optional(),
        widgetId: z.string().max(100).optional(),
        x: cell(0, 11),
        y: cell(0, 10_000),
        w: cell(1, 12),
        h: cell(1, 24),
      }),
      async execute({ change, widget, dashboardId, widgetId, ...place }) {
        const item =
          dashboardId !== undefined && widgetId !== undefined
            ? dashboardItemId(dashboardId, widgetId)
            : widget;
        const wanted = Object.fromEntries(
          Object.entries({ kind: change, widget: item, ...place }).filter(
            ([, value]) => value !== undefined,
          ),
        );
        const changed = await changeOverviewLayout(projectId, wanted, deps, null);
        if (!changed.ok) return refusal(changed);
        if (changed.changed) changes.count += 1;
        return {
          changed: changed.changed ?? "The layout was that one already.",
          undo: changed.undo,
        };
      },
    }),
  };
}

function refusal({ reason }: LayoutRefused) {
  return { isError: true, error: reason, message: LAYOUT_REFUSALS[reason] };
}
