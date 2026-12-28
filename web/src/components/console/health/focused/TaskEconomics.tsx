"use client";

import { cn } from "@ratel/design-system/cn";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Section } from "@ratel/design-system/section";
import { EmptyState, Skeleton } from "@ratel/design-system/states";
import { ChartLine, Shapes } from "lucide-react";
import { useId, useState } from "react";
import { NounTitle } from "@/components/console/health/v2/NounTitle";
import { percent, plural } from "@/components/console/sentiment/copy";
import { RootCauseLink } from "@/components/console/sentiment/RootCausesHost";
import { areaPath, gapSegments, labelEvery, smoothPath } from "@/lib/platform/chart";
import {
  type EconomicsDay,
  type EconomicsIntentRow,
  type IntentSort,
  type IntentSortColumn,
  sortIntentRows,
} from "@/lib/views/health/task-economics/view";
import { formatUsd } from "@/lib/views/health/tiles";
import { NO_VALUE } from "@/lib/views/home/overview-model";
import { dayStops } from "@/lib/views/traces/sentiment/mood";

/**
 * Whether the numbers improve, and which kind of request to fix first, inside Task details: two
 * small daily charts, one measure each, then the intents with their tasks, success rate and cost
 * per successful task. A day with no task or no cost is a gap. An intent narrows Root cause
 * analysis, at the panel's bottom, to it.
 */
export function TaskEconomics({
  days,
  windowDays,
  intents,
  capped,
}: {
  days: readonly EconomicsDay[];
  /** The window the days cover, named in the charts' heading. */
  windowDays: number;
  intents: readonly EconomicsIntentRow[];
  /** The intents cover the newest tasks only. */
  capped: boolean;
}) {
  const anyTask = days.some((day) => day.traffic > 0);
  if (!anyTask)
    return (
      <EmptyState
        icon={ChartLine}
        title="No tasks with a result yet"
        description="The charts and the intents fill once your agent's tasks end in this window."
      />
    );
  return (
    <>
      <Section
        title={
          <NounTitle icon={ChartLine}>{`Day by day, last ${plural(windowDays, "day")}`}</NounTitle>
        }
      >
        <div className="grid gap-4 md:grid-cols-2" data-health-task-economics-section="">
          <DayChart
            title="Success rate"
            days={days}
            values={days.map((day) => day.successRate)}
            unit="share"
            empty="No day had a task"
          />
          <DayChart
            title="Cost per successful task"
            days={days}
            values={days.map((day) => day.costPerSuccess)}
            unit="usd"
            empty="No day had a priced successful task"
          />
        </div>
      </Section>
      <Section title={<NounTitle icon={Shapes}>By intent</NounTitle>}>
        <IntentTable rows={intents} />
        {capped ? (
          <p className="mt-2 text-xs text-fg-subtle">
            More tasks than the intent split reads: the intents cover the newest tasks only.
          </p>
        ) : null}
      </Section>
    </>
  );
}

/** Its place while it loads; the numbers and rows above it are already drawn. */
export function TaskEconomicsSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-3" data-health-task-economics-section="loading">
      <div className="grid gap-4 md:grid-cols-2">
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
      <Skeleton className="h-48" />
    </div>
  );
}

const WIDTH = 400;
const HEIGHT = 96;
const PAD = 6;

const format = (value: number, unit: "share" | "usd") =>
  unit === "share" ? percent(value) : formatUsd(value);

/** One measure over the window's days: a line, broken where a day has no value. */
function DayChart({
  title,
  days,
  values,
  unit,
  empty,
}: {
  title: string;
  days: readonly EconomicsDay[];
  values: readonly (number | null)[];
  unit: "share" | "usd";
  empty: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const known = values.filter((value): value is number => value !== null);
  const top = unit === "share" ? 1 : Math.max(...known, 0) * 1.15 || 1;
  const last = days.length - 1;
  const x = (at: number) => PAD + (last > 0 ? (at * (WIDTH - PAD * 2)) / last : WIDTH / 2 - PAD);
  const y = (value: number) => PAD + (1 - value / top) * (HEIGHT - PAD * 2);
  const tick = labelEvery(days.length, 4);
  const shown = active === null ? null : days[active];
  const shownValue = active === null ? null : (values[active] ?? null);
  // Each day in the color of its success rate, red to yellow to green, as Satisfaction day by day.
  const gradient = `economics-day-${useId().replace(/:/g, "")}`;
  const stops = dayStops(days.map((day) => day.successRate));
  return (
    <div
      className="rounded-lg border border-line bg-raised p-4 shadow-card"
      data-economics-chart={unit}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-medium text-fg-subtle">{title}</h3>
        <span className="text-xs text-fg-subtle tabular-nums">
          {unit === "share" ? "0–100%" : `0–${formatUsd(top)}`}
        </span>
      </div>
      {known.length === 0 ? (
        <p className="mt-3 text-ui text-fg-muted">{empty}</p>
      ) : (
        <div
          className="relative mt-2"
          onPointerLeave={() => setActive(null)}
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const at = ((event.clientX - rect.left) / rect.width) * last;
            setActive(Math.max(0, Math.min(last, Math.round(at))));
          }}
        >
          <svg
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            width="100%"
            height={HEIGHT}
            preserveAspectRatio="none"
            role="img"
            aria-label={`${title} day by day: ${days
              .map((day, at) => {
                const value = values[at];
                return `${day.day} ${value === null || value === undefined ? "no value" : format(value, unit)}`;
              })
              .join(", ")}`}
          >
            <defs>
              <linearGradient
                id={gradient}
                gradientUnits="userSpaceOnUse"
                x1={x(0)}
                x2={x(Math.max(1, last))}
                y1={0}
                y2={0}
              >
                {stops.map((stop) => (
                  <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
                ))}
              </linearGradient>
              {/* Under the line the color fades out, top to bottom. */}
              <linearGradient id={`${gradient}-fade`} x1={0} x2={0} y1={0} y2={1}>
                <stop offset={0} stopColor="white" stopOpacity={0.45} />
                <stop offset={1} stopColor="white" stopOpacity={0} />
              </linearGradient>
              <mask id={`${gradient}-mask`} maskUnits="userSpaceOnUse">
                <rect x={0} y={0} width={WIDTH} height={HEIGHT} fill={`url(#${gradient}-fade)`} />
              </mask>
            </defs>
            <line
              x1={PAD}
              x2={WIDTH - PAD}
              y1={HEIGHT - PAD}
              y2={HEIGHT - PAD}
              stroke="var(--ds-line)"
              vectorEffect="non-scaling-stroke"
            />
            {gapSegments(values).map((segment) => {
              const run = segment.map((at) => [x(at), y(values[at] ?? 0)] as const);
              return run.length === 1 ? (
                // A day alone between gaps: a short tick, since a line needs two days.
                <line
                  key={segment[0]}
                  x1={(run[0]?.[0] ?? 0) - 3}
                  x2={(run[0]?.[0] ?? 0) + 3}
                  y1={run[0]?.[1] ?? 0}
                  y2={run[0]?.[1] ?? 0}
                  stroke={`url(#${gradient})`}
                  strokeWidth={3}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ) : (
                <g key={segment[0]}>
                  <path
                    d={areaPath(run, HEIGHT - PAD)}
                    fill={`url(#${gradient})`}
                    mask={`url(#${gradient}-mask)`}
                  />
                  <path
                    d={smoothPath(run)}
                    fill="none"
                    stroke={`url(#${gradient})`}
                    strokeWidth={2.5}
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              );
            })}
            {active !== null ? (
              <line
                x1={x(active)}
                x2={x(active)}
                y1={PAD}
                y2={HEIGHT - PAD}
                stroke="var(--ds-fg-subtle)"
                strokeDasharray="2 3"
                vectorEffect="non-scaling-stroke"
              />
            ) : null}
          </svg>
          <div className="relative h-4 text-xs text-fg-subtle" aria-hidden>
            {days.map((day, at) =>
              tick(at) ? (
                <span
                  key={day.day}
                  className={cn(
                    "absolute whitespace-nowrap tabular-nums",
                    at === last ? "-translate-x-full" : at > 0 && "-translate-x-1/2",
                  )}
                  style={{ left: `${(x(at) / WIDTH) * 100}%` }}
                >
                  {dayLabel(day.day)}
                </span>
              ) : null,
            )}
          </div>
        </div>
      )}
      <p className="mt-1 min-h-4 text-xs text-fg-muted tabular-nums" aria-hidden>
        {shown
          ? `${dayLabel(shown.day)}: ${shownValue === null ? "no value" : format(shownValue, unit)} · ${plural(shown.traffic, "task")}`
          : null}
      </p>
    </div>
  );
}

const ROW_LINK =
  "rounded-sm underline-offset-4 outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus";

/** About four rows tall, framed: the table scrolls in its own box, under a header that stays. */
export const INTENT_BOX =
  "max-h-44 overflow-y-auto overscroll-contain rounded-lg border border-line";

/** Each column sorts both ways: a click on its header, then another, turns the order around. */
export function IntentTable({ rows }: { rows: readonly EconomicsIntentRow[] }) {
  const [sort, setSort] = useState<IntentSort | null>(null);
  const sortable = (id: IntentSortColumn, numeric: boolean) => ({
    sortHref: () => "#task-economics",
    onSort: (direction: "asc" | "desc") => setSort({ id, direction }),
    defaultDirection: numeric ? ("desc" as const) : ("asc" as const),
  });
  const columns: Column<EconomicsIntentRow>[] = [
    {
      id: "label",
      header: "Intent",
      ...sortable("label", false),
      cell: (row) => (
        <RootCauseLink
          href={row.href}
          className={cn(ROW_LINK, "block truncate", !row.named && "text-fg-muted")}
          data-economics-intent={row.key}
        >
          {row.label}
        </RootCauseLink>
      ),
    },
    {
      id: "traffic",
      header: "Tasks",
      align: "right",
      width: "6rem",
      ...sortable("traffic", true),
      cell: (row) => row.traffic.toLocaleString("en-US"),
    },
    {
      id: "successRate",
      header: "Success rate",
      align: "right",
      width: "8rem",
      ...sortable("successRate", true),
      cell: (row) => (row.successRate === null ? NO_VALUE : percent(row.successRate)),
    },
    {
      id: "costPerSuccess",
      header: "Cost per successful task",
      align: "right",
      width: "12rem",
      hiddenBelow: "sm",
      ...sortable("costPerSuccess", true),
      cell: (row) => (row.costPerSuccess === null ? NO_VALUE : formatUsd(row.costPerSuccess)),
    },
  ];
  return (
    <div id="task-economics" className={INTENT_BOX} data-economics-intents="">
      <DataTable
        caption="Tasks by intent"
        columns={columns}
        rows={sortIntentRows(rows, sort)}
        rowKey={(row) => row.key}
        {...(sort ? { sort } : {})}
        density="compact"
      />
    </div>
  );
}

/** A day as "Nov 3". */
function dayLabel(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime())
    ? day
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}
