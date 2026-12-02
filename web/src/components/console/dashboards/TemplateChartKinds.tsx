import {
  Boxes,
  ChartColumn,
  ChartLine,
  Funnel,
  Globe,
  Hash,
  type LucideIcon,
  Route,
  Table2,
  Workflow,
} from "lucide-react";
import type { WidgetChart } from "@/lib/views/dashboards/types";

/** The chart kinds of a template's widgets as small icons, with no image files. */

const CHARTS: Record<WidgetChart, { icon: LucideIcon; label: string }> = {
  line: { icon: ChartLine, label: "Line" },
  bar: { icon: ChartColumn, label: "Bar" },
  number: { icon: Hash, label: "Number" },
  table: { icon: Table2, label: "Table" },
  flow: { icon: Workflow, label: "Flow" },
  step_flow: { icon: Route, label: "Step flow" },
  funnel: { icon: Funnel, label: "Funnel" },
  clusters: { icon: Boxes, label: "Clusters" },
  geography: { icon: Globe, label: "Map" },
};

/** Each chart kind of the widgets once, in the order they first appear, with how many of each. */
export function ChartKinds({ widgets }: { widgets: readonly { chart: WidgetChart }[] }) {
  const counts = new Map<WidgetChart, number>();
  for (const { chart } of widgets) counts.set(chart, (counts.get(chart) ?? 0) + 1);
  return (
    <span className="flex items-center gap-2">
      {[...counts].map(([chart, count]) => (
        <span
          key={chart}
          title={`${count} ${chartLabel(chart).toLowerCase()}`}
          className="inline-flex items-center gap-0.5 tabular-nums"
        >
          <ChartIcon chart={chart} className="size-3.5" />
          <span aria-hidden>{count}</span>
          <span className="sr-only">{`${count} ${chartLabel(chart).toLowerCase()}`}</span>
        </span>
      ))}
    </span>
  );
}

export function ChartIcon({ chart, className }: { chart: WidgetChart; className?: string }) {
  const Icon = CHARTS[chart].icon;
  return <Icon className={className} aria-hidden strokeWidth={1.5} />;
}

export function chartLabel(chart: WidgetChart): string {
  return CHARTS[chart].label;
}
