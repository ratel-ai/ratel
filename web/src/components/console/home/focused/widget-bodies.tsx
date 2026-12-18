import { buttonVariants } from "@ratel/design-system/button-variants";
import { StatRow } from "@ratel/design-system/stat-row";
import { ArrowRight, CircleCheck, Hourglass, Inbox, Lock, SquareCheckBig } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { AttentionList, HealthUnlockRow } from "@/components/console/home/AttentionList";
import { AlertsWidget } from "@/components/console/home/focused/AlertsWidget";
import { HealthWidget } from "@/components/console/home/focused/HealthWidget";
import {
  EmptyAction,
  type EmptyWindow,
  TracesAction,
  WidgetEmpty,
} from "@/components/console/home/focused/WidgetEmpty";
import { focusedStats, isSdkOnly } from "@/components/console/home/overview-stats";
import { TopologyMap } from "@/components/console/topology/TopologyMap";
import { fmtCount } from "@/lib/platform/format";
import { economicsStats } from "@/lib/views/health/task-economics/stats";
import { healthUnlockLine } from "@/lib/views/health/unlock";
import type {
  FocusedAttention,
  FocusedOverviewBase,
  FocusedOverviewData,
  FocusedTasks,
  MetricsData,
} from "@/lib/views/home/focused-load";
import {
  OVERVIEW_WIDGETS,
  type OverviewItemId,
  type OverviewWidgetId,
} from "@/lib/views/overview-layout/domain/layout";

/** Every widget of the Overview, and its dashboard widgets. */
export type WidgetBodies = Readonly<Record<OverviewWidgetId, ReactNode>> &
  Readonly<Partial<Record<OverviewItemId, ReactNode>>>;

export type PeekHref = (peek: string) => string;

/** What one widget's body is drawn from: the page's base and that widget's own data. */
export type WidgetData = FocusedOverviewBase &
  // The agent's block has no data of its own: the page gives its panel.
  Partial<Pick<FocusedOverviewData, Exclude<OverviewWidgetId, "agent">>>;

/** What each widget holds, drawn on the server. Null for a widget the loader did not read. */
export function widgetBodies(
  data: FocusedOverviewData,
  linked: boolean,
  /** Where a Panel opens from somewhere other than the page (an MCP App view); absent, in place. */
  peekHref?: PeekHref,
): Record<OverviewWidgetId, ReactNode> {
  return Object.fromEntries(
    OVERVIEW_WIDGETS.map((id) => [id, widgetBody(id, data, linked, peekHref)]),
  ) as Record<OverviewWidgetId, ReactNode>;
}

/** One widget's body, from the base and its own data only: the page streams each on its own. */
export function widgetBody(
  id: OverviewWidgetId,
  data: WidgetData,
  linked: boolean,
  peekHref?: PeekHref,
): ReactNode {
  const { root, rangeParam } = data;
  const at: EmptyWindow = { window: data.window, tracesSeen: data.tracesSeen };
  // The page has one window: a reload is the page itself.
  const reload = root;
  switch (id) {
    case "metrics": {
      const { metrics } = data;
      return metrics === "failed" ? (
        <NotLoaded title="These numbers did not load." href={reload} />
      ) : (
        metrics && <Metrics data={metrics} at={at} peekHref={peekHref} />
      );
    }
    case "topology": {
      const { topology } = data;
      // The console draws the isometric map (`console-widget-bodies.tsx`); here, the flat one.
      if (topology === "failed") return <NotLoaded title="The map did not load." href={reload} />;
      return (
        topology && (
          <TopologyMap
            projectId={data.project.id}
            graph={topology}
            range={rangeParam}
            linked={linked}
            bare
            empty={at}
          />
        )
      );
    }
    case "health": {
      const { health } = data;
      return health?.card.kind === "state" && health.card.reason === "failed" ? (
        <NotLoaded title={health.card.line} href={reload} />
      ) : (
        health && <HealthWidget health={health} at={at} />
      );
    }
    case "attention": {
      const { attention } = data;
      return (
        attention && (
          <NeedsAttention attention={attention} at={at} reload={reload} peekHref={peekHref} />
        )
      );
    }
    case "alerts": {
      const { alerts } = data;
      return alerts === "failed" ? (
        <NotLoaded title="The alerts did not load." href={reload} />
      ) : (
        alerts && <AlertsWidget alerts={alerts} />
      );
    }
    case "tasks": {
      const { tasks } = data;
      return tasks === "failed" ? (
        <NotLoaded title="Successful tasks did not load." href={reload} />
      ) : (
        tasks && <SuccessfulTasks tasks={tasks} at={at} />
      );
    }
    // The agent's block is its panel, which the page gives.
    case "agent":
      return null;
  }
}

function Metrics({
  data,
  at,
  peekHref,
}: {
  data: MetricsData;
  at: EmptyWindow;
  peekHref?: PeekHref;
}) {
  const stats = focusedStats(data).map(({ peek, ...stat }) =>
    peek && peekHref ? { ...stat, href: peekHref(peek) } : { ...stat, peek },
  );
  const row = (
    <StatRow
      stats={stats}
      // No frame: only the lines between the numbers. A change that does not fit beside its number goes under it.
      className="min-h-0 flex-1 overflow-auto rounded-none border-0 lg:[&>div]:px-3 lg:[&>div]:py-2.5 [&>div:hover]:bg-app [&>div:hover_dt]:text-fg [&_dd]:flex-wrap"
    />
  );
  // The numbers stay: a zero is a zero, and what needs a run is a dash.
  if (data.traces.count > 0 || isSdkOnly(data)) return row;
  return (
    <>
      {row}
      <div
        data-widget-empty="metrics"
        className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-line px-3 py-2"
      >
        <p className="min-w-0 flex-1 basis-56 text-ui text-fg-muted">
          {at.tracesSeen === "none" ? "No traces yet." : `No runs in the last ${at.window} days.`}{" "}
          Send traces to fill in these numbers.
        </p>
        <TracesAction />
      </div>
    </>
  );
}

/** Agent health's four task numbers, each opening Agent health; the same numbers as there. */
function SuccessfulTasks({ tasks, at }: { tasks: FocusedTasks; at: EmptyWindow }) {
  const { totals, href, windowDays } = tasks;
  if (totals.traffic + totals.unknown === 0)
    return (
      <WidgetEmpty
        name="tasks"
        icon={SquareCheckBig}
        title="No tasks yet"
        description={`No task ended in the last ${windowDays} days. Tasks show up after the next reading of your agent's runs.`}
        action={<EmptyAction href={href}>Open Agent health</EmptyAction>}
      />
    );
  const stats = economicsStats(tasks).map((stat) => ({
    label: stat.label,
    value: <span data-overview-task-stat={stat.key}>{stat.value}</span>,
    ...(stat.delta ? { delta: stat.delta } : {}),
    ...(stat.hint ? { hint: stat.hint } : {}),
    href,
  }));
  return (
    <>
      <StatRow
        stats={stats}
        // As Metrics: no frame, only the lines between the numbers.
        className="min-h-0 flex-1 overflow-auto rounded-none border-0 shadow-none lg:[&>div]:px-3 lg:[&>div]:py-2.5 [&>div:hover]:bg-app [&>div:hover_dt]:text-fg"
      />
      {windowDays < at.window ? (
        <p className="shrink-0 border-t border-line px-3 py-1.5 text-xs text-fg-subtle">
          Last {windowDays} days, the most your plan reads
        </p>
      ) : null}
    </>
  );
}

function NeedsAttention({
  attention,
  at,
  reload,
  peekHref,
}: {
  attention: FocusedAttention;
  at: EmptyWindow;
  reload: string;
  peekHref?: PeekHref;
}) {
  const { moreIssues, healthHref, partial, healthLock } = attention;
  const items = attention.items.map((item) =>
    item.target.kind === "peek" && peekHref
      ? { ...item, target: { kind: "link" as const, href: peekHref(item.target.peek) } }
      : item,
  );
  if (items.length === 0 && partial)
    return <NotLoaded title="Needs attention did not load." href={reload} />;
  if (items.length === 0) return <NothingListed attention={attention} at={at} />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <AttentionList items={items} />
      {partial ? (
        <p className="border-t border-line px-4 py-2.5 text-xs text-fg-subtle">
          Some checks did not load.
        </p>
      ) : null}
      {healthLock ? (
        <HealthUnlockRow lock={healthLock} href={healthHref} className="border-t border-line" />
      ) : null}
      {moreIssues > 0 ? (
        <Link
          href={healthHref}
          data-attention-more
          className="flex min-h-11 items-center gap-1 border-t border-line px-4 text-ui text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
        >
          {fmtCount(moreIssues)} more in Agent health
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ) : null}
    </div>
  );
}

/** An empty list says "nothing" only where everything was checked. */
function NothingListed({
  attention: { state, moreIssues, healthHref, healthLock },
  at,
}: {
  attention: FocusedAttention;
  at: EmptyWindow;
}) {
  const openHealth = <EmptyAction href={healthHref}>Open Agent health</EmptyAction>;
  switch (state) {
    case "no_data":
      return (
        <WidgetEmpty
          name="attention-no-data"
          icon={Inbox}
          title="Nothing to check yet"
          description={`${at.tracesSeen === "none" ? "There are no traces yet." : `Nothing arrived in the last ${at.window} days.`} Send traces, and failed runs, issues and fixes show up here.`}
          action={<TracesAction />}
        />
      );
    case "collecting":
      return (
        <WidgetEmpty
          name="attention-collecting"
          icon={Hourglass}
          title={healthLock ? healthUnlockLine(healthLock) : "Agent health is still collecting"}
          description="The issues it finds show up here once it unlocks. Failed runs and fixes show up already."
          action={openHealth}
        />
      );
    case "early":
      return (
        <WidgetEmpty
          name="attention-early"
          icon={Hourglass}
          title="Too early to say"
          description="Nothing is found so far. Agent health has no full reading yet, so issues can still show up."
          action={openHealth}
        />
      );
    case "locked":
      return (
        <WidgetEmpty
          name="attention-locked"
          icon={Lock}
          title={`${fmtCount(moreIssues)} ${moreIssues === 1 ? "issue is" : "issues are"} not on your plan`}
          description="Your plan hides what was found. Agent health says how to see it."
          action={openHealth}
        />
      );
    case "clear":
      return (
        <WidgetEmpty
          name="attention-clear"
          icon={CircleCheck}
          title="Nothing needs you right now"
          description="Failed runs, issues and fixes show up here."
          action={openHealth}
        />
      );
  }
}

export function NotLoaded({ title, href }: { title: string; href: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-4 text-center">
      <p className="text-sm text-danger">{title}</p>
      <Link href={href} className={buttonVariants({ variant: "secondary", size: "sm" })}>
        Try again
      </Link>
    </div>
  );
}
