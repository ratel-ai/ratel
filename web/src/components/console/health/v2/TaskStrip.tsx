import { cn } from "@ratel/design-system/cn";
import { Skeleton } from "@ratel/design-system/states";
import { ArrowRight, CircleCheck } from "lucide-react";
import Link from "next/link";
import { formatHallucinationRate } from "@/components/console/hallucinations/copy";
import { percent, plural, STATUS_COLOR } from "@/components/console/sentiment/copy";
import { RootCauseLink } from "@/components/console/sentiment/RootCausesHost";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import { windowPhrase } from "@/lib/readings/trace-signals/view";
import { NONE_FOUND } from "@/lib/views/health/hallucinations/clean";
import type { HallucinationRateCard } from "@/lib/views/health/hallucinations/rate-card";
import type { TaskCompletionCard } from "@/lib/views/health/root-causes/completion-card";
import { TASK_FILTER_LABEL, TASK_FILTER_MEANING } from "@/lib/views/traces/sentiment/page-kinds";
import type { TaskFilter } from "@/lib/views/traces/sentiment/page-paths";

const LINK =
  "rounded-sm underline-offset-4 outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus";

const ROW = "flex h-8 items-center gap-2 text-ui";
const AVERAGE = "w-24 shrink-0 text-right tabular-nums";

/** The two averages of a status row, as text. */
export interface StatusRowAverages {
  toolCalls: string;
  cost: string;
}

/**
 * What the window's tasks came to, beside the score: a bar where only what went wrong has a
 * color, the count of each status, and, on their own under them, the hallucinations when detection
 * is on. "See more details" opens Task details, a panel with the numbers, the days, the intents and
 * the root causes; a status that needs explaining opens it narrowed to that status.
 */
export function TaskStrip({
  card,
  hallucinations,
  windowDays,
}: {
  /** `sentimentAnalysis`; null when it is off. */
  card: TaskCompletionCard | null;
  /** `hallucinationDetection`; null when it is off. */
  hallucinations: HallucinationRateCard | null;
  windowDays: TaskCompletionCard["windowDays"];
}) {
  return (
    <div className="flex flex-col gap-6">
      {card ? <Tasks card={card} /> : null}
      {hallucinations ? <Hallucinations card={hallucinations} windowDays={windowDays} /> : null}
    </div>
  );
}

function Tasks({ card }: { card: TaskCompletionCard }) {
  if (card.total === 0)
    return (
      <p className="text-ui text-fg-muted" data-health-task-completion="none">
        No tasks read {windowPhrase(card.windowDays)}. They show up after the next reading of your
        agent&apos;s runs.
      </p>
    );
  return (
    <div data-health-task-completion="ready">
      <div className="flex h-7 items-center justify-between gap-3 text-ui text-fg-muted">
        <span>{`${plural(card.total, "task")} ${windowPhrase(card.windowDays)}`}</span>
        <RootCauseLink
          href={card.href}
          className={cn(LINK, "inline-flex items-center gap-1")}
          data-task-completion-open=""
        >
          See more details
          <ArrowRight aria-hidden className="size-3" />
        </RootCauseLink>
      </div>
      <TaskStatusRows card={card} />
    </div>
  );
}

/**
 * The bar where only what went wrong has a color, then one row per status. A status that needs
 * explaining opens Task details narrowed to it; inside the panel it narrows Root cause analysis.
 * The panel adds two columns, average tool calls and cost; the page's card has none.
 */
export function TaskStatusRows({
  card,
  averages = null,
}: {
  card: TaskCompletionCard;
  /** Null draws no columns; a status that is missing is still loading. */
  averages?: Partial<Record<TaskFilter, StatusRowAverages>> | null;
}) {
  return (
    <div data-task-status-rows="">
      <span
        role="img"
        aria-label={`Tasks by status: ${card.statuses.map((status) => `${TASK_FILTER_LABEL[status.filter]} ${percent(status.share)}`).join(", ")}`}
        // In the label's own line, so these rows sit level with the column beside them.
        className="mt-1 mb-2 flex h-1.5 w-full gap-px overflow-hidden rounded-full"
      >
        {card.statuses.map((status) =>
          status.tasks > 0 ? (
            <span
              key={status.filter}
              className={cn("h-full min-w-0.5", swatch(status.filter))}
              style={{ flexGrow: status.tasks, flexBasis: 0 }}
            />
          ) : null,
        )}
      </span>
      {averages ? (
        <div aria-hidden className="flex h-7 items-center gap-2 text-xs text-fg-subtle">
          <span className="min-w-0 flex-1" />
          <span className={AVERAGE}>Avg tool calls</span>
          <span className={AVERAGE}>Avg cost</span>
        </div>
      ) : null}
      <ul aria-label="Tasks by status" className="divide-y divide-line">
        {card.statuses.map((status) => {
          const cells = (
            <>
              <span
                aria-hidden
                className={cn("size-2 shrink-0 rounded-[2px]", swatch(status.filter))}
              />
              <span className="min-w-0 flex-1 truncate">{TASK_FILTER_LABEL[status.filter]}</span>
              <span className="font-medium text-fg tabular-nums">{percent(status.share)}</span>
              <span className="w-12 text-right text-xs text-fg-subtle tabular-nums">
                {formatCount(status.tasks)}
              </span>
              {averages ? (
                <>
                  <Average label="Avg tool calls" value={averages[status.filter]?.toolCalls} />
                  <Average label="Avg cost" value={averages[status.filter]?.cost} />
                </>
              ) : null}
            </>
          );
          return (
            <li
              key={status.filter}
              title={TASK_FILTER_MEANING[status.filter]}
              data-task-status={status.filter}
            >
              {status.href ? (
                <RootCauseLink href={status.href} className={cn(ROW, LINK, "text-fg-muted")}>
                  {cells}
                </RootCauseLink>
              ) : (
                <div className={cn(ROW, "text-fg-muted")}>{cells}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One average, with its column's name for a screen reader; a placeholder while it loads. */
function Average({ label, value }: { label: string; value: string | undefined }) {
  return (
    <span className={AVERAGE} data-task-status-average="">
      {value === undefined ? (
        <Skeleton className="ml-auto h-3 w-10" />
      ) : (
        <>
          <span className="sr-only">{`${label} `}</span>
          {value}
        </>
      )}
    </span>
  );
}

/** Each status in its own color: green completed, yellow after friction, red not completed. */
function swatch(filter: TaskCompletionCard["statuses"][number]["filter"]): string {
  return STATUS_COLOR[filter].bg;
}

/**
 * Hallucinations on their own under the tasks, with no box: the share of turns with at least one,
 * how it moved from the window before, and its trend by day as a turquoise line. A rate where lower
 * is better gets no ring or bar, which would read as something to fill. Before a reading, or where
 * nothing could be checked, a line says why there is no share; a window without any says so.
 */
function Hallucinations({
  card,
  windowDays,
}: {
  card: HallucinationRateCard;
  windowDays: TaskCompletionCard["windowDays"];
}) {
  const measured = card.read && card.checked && card.turns > 0;
  const hint = !card.read
    ? "Not read yet"
    : !card.checked
      ? "Checks start when your agent sends error text or replies"
      : `No turns ${windowPhrase(windowDays)}`;
  const clean = measured && card.occurrences === 0;
  const change = measured ? rateChange(card.rate, card.previousRate, windowDays) : null;
  return (
    <div data-health-hallucination-rate="">
      <div className="flex h-7 items-center justify-between gap-3 text-ui text-fg-muted">
        <span>{`Turns with hallucinations ${windowPhrase(windowDays)}`}</span>
        <Link
          href={card.href}
          className={cn(LINK, "inline-flex items-center gap-1")}
          data-health-hallucination-open=""
        >
          See hallucinations
          <ArrowRight aria-hidden className="size-3" />
        </Link>
      </div>
      {measured ? (
        <div className="mt-1 flex items-end justify-between gap-4">
          <div className="flex flex-col gap-0.5">
            <span className="text-2xl font-semibold text-fg tabular-nums">
              {formatHallucinationRate(card.rate)}
            </span>
            {clean ? (
              <span
                className="inline-flex items-center gap-1.5 text-xs text-fg-subtle"
                data-health-hallucination-clean=""
              >
                <CircleCheck aria-hidden className="size-3.5 text-success" />
                {NONE_FOUND}
              </span>
            ) : change ? (
              <span
                className={cn("text-xs font-medium tabular-nums", change.tone)}
                data-health-hallucination-change={change.direction}
              >
                {change.text}
              </span>
            ) : null}
          </div>
          <Trend rates={card.trend} />
        </div>
      ) : (
        <p className="text-xs text-fg-subtle">{hint}</p>
      )}
    </div>
  );
}

/** How the rate moved from the window before, in percentage points: down is good. */
function rateChange(
  rate: number | null,
  previous: number | null,
  windowDays: TaskCompletionCard["windowDays"],
): { direction: "down" | "up" | "flat"; text: string; tone: string } | null {
  if (rate === null || previous === null) return null;
  const points = Math.round((rate - previous) * 1000) / 10;
  const before = `vs the ${plural(windowDays, "day")} before`;
  if (points === 0)
    return { direction: "flat", text: `No change ${before}`, tone: "text-fg-subtle" };
  return points < 0
    ? { direction: "down", text: `▼ ${Math.abs(points)} pt ${before}`, tone: "text-success" }
    : { direction: "up", text: `▲ ${points} pt ${before}`, tone: "text-danger" };
}

const TREND_W = 120;
const TREND_H = 32;
/** One trend per page, so a fixed id is unique. */
const TREND_FADE = "health-hallucination-trend-fade";

/** The rate by day, oldest first, as a line; a day with no turns is skipped. Its own scale, from 0. */
function Trend({ rates }: { rates: ReadonlyArray<number | null> }) {
  const points = rates.flatMap((rate, day) => (rate === null ? [] : [{ day, rate }]));
  if (points.length < 2) return null;
  const top = Math.max(...points.map((point) => point.rate)) * 1.2 || 1;
  const xy = points.map(({ day, rate }) => ({
    x: (day / (rates.length - 1)) * TREND_W,
    y: TREND_H - (rate / top) * TREND_H,
  }));
  const last = xy[xy.length - 1]!;
  const first = xy[0]!;
  const line = xy.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg
      aria-hidden
      width={TREND_W}
      height={TREND_H}
      className="shrink-0 overflow-visible text-chart-3"
      data-health-hallucination-trend=""
    >
      <defs>
        {/* The area under the line: its color, fading out toward the bottom. */}
        <linearGradient id={TREND_FADE} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity={0.25} />
          <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
        </linearGradient>
      </defs>
      <polygon
        points={`${first.x.toFixed(1)},${TREND_H} ${line} ${last.x.toFixed(1)},${TREND_H}`}
        fill={`url(#${TREND_FADE})`}
      />
      <polyline
        points={line}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r={2.5} fill="currentColor" />
    </svg>
  );
}
