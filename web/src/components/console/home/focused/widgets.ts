import {
  Bell,
  BellRing,
  ChartNoAxesColumn,
  HeartPulse,
  type LucideIcon,
  Sparkles,
  SquareCheckBig,
  Waypoints,
} from "lucide-react";
import {
  type OfferedWidgets,
  type OverviewLayout,
  type OverviewWidgetId,
  offeredWidgets,
  WIDGET_TITLES,
} from "@/lib/views/overview-layout/domain/layout";

/** What the Overview calls each widget, in its heading, in edit mode and in the Add widget dialog. */
export const WIDGETS: Readonly<
  Record<OverviewWidgetId, { title: string; description: string; icon: LucideIcon }>
> = {
  metrics: {
    title: WIDGET_TITLES.metrics,
    description: "Runs, failed runs, median duration and spend.",
    icon: ChartNoAxesColumn,
  },
  topology: {
    title: WIDGET_TITLES.topology,
    description: "Who hands work to whom, and what they call.",
    icon: Waypoints,
  },
  health: {
    title: WIDGET_TITLES.health,
    description: "One number for how well your agents work.",
    icon: HeartPulse,
  },
  attention: {
    title: WIDGET_TITLES.attention,
    description: "Failed runs, issues and fixes to look at.",
    icon: Bell,
  },
  alerts: {
    title: WIDGET_TITLES.alerts,
    description: "Alert rules that fire now.",
    icon: BellRing,
  },
  agent: {
    title: WIDGET_TITLES.agent,
    description: "The agent's briefing and the cards that wait for you.",
    icon: Sparkles,
  },
  tasks: {
    title: WIDGET_TITLES.tasks,
    description: "Tasks, success rate, successful tasks and cost per successful task.",
    icon: SquareCheckBig,
  },
};

/** The widgets of a layout: it holds every one the server offers. */
export function offeredTo(layout: OverviewLayout): OfferedWidgets {
  const ids = new Set(layout.map(({ id }) => id));
  // A layout with the agent's block is the setup's; one with Successful tasks was offered it.
  return offeredWidgets(ids.has("agent"), { tasks: ids.has("tasks") }).filter(({ id }) =>
    ids.has(id),
  );
}
