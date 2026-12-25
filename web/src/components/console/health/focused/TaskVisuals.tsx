import { cn } from "@ratel/design-system/cn";
import { Tooltip } from "@ratel/design-system/tooltip";
import { ArrowDown, ArrowUp } from "lucide-react";
import { percent, STATUS_COLOR } from "@/components/console/sentiment/copy";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import {
  costText,
  gainPoints,
  type IssueGain,
  type MeasuredTasks,
  rateText,
} from "@/lib/views/health/task-issues/gain";

/**
 * What issues do to tasks, drawn instead of told: the part of the failed tasks they stand for, and
 * how far the numbers move with the issues fixed. The numbers stand beside every bar, so
 * no color carries a meaning alone.
 */

const FAILED = STATUS_COLOR.not_completed.bg;
const SLOWED = STATUS_COLOR.completed_after_friction.bg;

/** "40%", and "<1%" for a part too small to round to one. */
export const shareText = (share: number): string =>
  share > 0 && share < 0.005 ? "<1%" : percent(share);

/** A track with its filled part; the numbers beside it say it in words. */
function Bar({ share, className }: { share: number; className: string }) {
  return (
    <span aria-hidden className="flex h-2 w-full overflow-hidden rounded-[4px] bg-fg/8">
      <span
        className={cn("h-full rounded-r-[4px]", share > 0 && "min-w-[3px]", className)}
        style={{ width: `${Math.min(1, Math.max(0, share)) * 100}%` }}
      />
    </span>
  );
}

/** A big share over its bar: "40%, 55 / 139, "of failed tasks". */
export function ShareMeter({
  share,
  count,
  total,
  kind,
}: {
  share: number;
  count: number;
  total: number;
  kind: "failed" | "slowed";
}) {
  return (
    <div className="flex min-w-48 flex-1 flex-col gap-2" data-share-meter={kind}>
      <div className="flex items-baseline gap-2">
        <span className="numeral text-fg">{shareText(share)}</span>
        <span className="ml-auto text-xs text-fg-subtle tabular-nums">
          {formatInteger(count)}
          <span aria-hidden> / </span>
          <span className="sr-only"> of </span>
          {formatInteger(total)}
        </span>
      </div>
      <Bar share={share} className={kind === "failed" ? FAILED : SLOWED} />
      <span className="text-ui text-fg-muted">
        of {kind === "failed" ? "failed tasks" : "tasks completed after friction"}
      </span>
    </div>
  );
}

/**
 * One number and where it goes, in one bar from zero: what stays is grey, and the part that is won
 * or lost is green or red.
 */
function ChangeBar({
  title,
  from,
  to,
  text,
  words,
  change,
  good,
  scale,
}: {
  title: string;
  from: number;
  to: number;
  text: (value: number) => string;
  /** What the two numbers are, read aloud: "Now", "If fixed". */
  words: readonly [string, string];
  /** How much it moves, already formatted: "up to 4.1 pts"; null when it does not. */
  change: string | null;
  good: boolean;
  /** The value of a full bar. */
  scale: number;
}) {
  const up = to > from;
  const Icon = up ? ArrowUp : ArrowDown;
  const width = (value: number) => `${scale > 0 ? (value / scale) * 100 : 0}%`;
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5"
      data-change={change === null ? "same" : up ? "up" : "down"}
    >
      <div className="flex items-baseline justify-between gap-2 text-ui">
        <span className="truncate text-fg-muted">{title}</span>
        {change ? (
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-0.5 self-center text-xs font-medium tabular-nums",
              good ? "text-success" : "text-danger",
            )}
          >
            <Icon aria-hidden className="size-3" />
            {change}
          </span>
        ) : (
          <span className="shrink-0 text-xs text-fg-subtle">No change</span>
        )}
      </div>
      <span aria-hidden className="flex h-2.5 w-full overflow-hidden rounded-[4px] bg-fg/8">
        <span className="h-full bg-fg-faint" style={{ width: width(Math.min(from, to)) }} />
        {change ? (
          <span
            className={cn("h-full min-w-[3px]", good ? "bg-success" : "bg-danger")}
            style={{ width: width(Math.abs(to - from)) }}
          />
        ) : null}
      </span>
      <div className="flex items-baseline gap-1.5 text-ui tabular-nums">
        <span className="text-fg-subtle">
          <span className="sr-only">{words[0]} </span>
          {text(from)}
        </span>
        {change ? (
          <>
            <span aria-hidden className="text-fg-subtle">
              →
            </span>
            <span className="font-medium text-fg">
              <span className="sr-only">{words[1]} </span>
              {text(to)}
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * How much the cost per successful task moves, as one percentage: a few percent of a bar say
 * nothing. The two costs, and the part of the tasks they are known for, show on hover and on focus.
 */
function CostChange({
  from,
  to,
  coverage,
  atMost,
}: {
  from: number;
  to: number;
  coverage: number | null;
  /** A ceiling; false for a tested fix, whose number is what to expect. */
  atMost: boolean;
}) {
  const same = from <= 0 || costText(from) === costText(to);
  const up = to > from;
  const known =
    coverage !== null && coverage < 1 ? `. Cost known for ${rateText(coverage)} of tasks` : "";
  return (
    <div
      className="flex min-w-0 flex-col gap-1"
      data-cost-change={same ? "same" : up ? "up" : "down"}
    >
      <span className="truncate text-ui text-fg-muted">Cost per successful task</span>
      <Tooltip
        content={`${costText(from)} now, ${costText(to)} if fixed${atMost ? ", at most" : ""}${known}`}
      >
        <span
          tabIndex={0}
          className="inline-flex items-center gap-1.5 self-start rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {same ? (
            <span className="text-ui text-fg-subtle">No change</span>
          ) : (
            <>
              <span className="sr-only">{`${up ? "Higher" : "Lower"} by ${atMost ? "at most" : "about"}`}</span>
              <span className="numeral text-fg">
                {/* The figures' own pixel face has the arrow too. */}
                <span aria-hidden className={cn("mr-1", up ? "text-danger" : "text-success")}>
                  {up ? "↑" : "↓"}
                </span>
                {rateText(Math.abs(to - from) / from)}
              </span>
            </>
          )}
        </span>
      </Tooltip>
    </div>
  );
}

const NOW_FIXED = ["Now", "If fixed"] as const;

/** What a fix can gain at most, in task completion and in the cost per successful task. */
export function GainVisual({ gain }: { gain: IssueGain }) {
  const { completion, cost, coverage } = gain;
  const points = completion ? gainPoints(completion) : 0;
  return (
    <div className={cn("grid gap-x-6 gap-y-3", completion && "sm:grid-cols-2")} data-issue-gain="">
      {completion ? (
        <ChangeBar
          title="Task completion"
          {...completion}
          text={rateText}
          words={NOW_FIXED}
          change={points === 0 ? null : gain.tested ? `${points} pts` : `up to ${points} pts`}
          good
          scale={1}
        />
      ) : null}
      {cost ? (
        <CostChange {...cost} coverage={coverage} atMost={!gain.tested} />
      ) : (
        <div className="flex min-w-0 flex-col gap-1" data-cost-change="unknown">
          <span className="truncate text-ui text-fg-muted">Cost per successful task</span>
          <span className="text-ui text-fg-subtle">No cost data</span>
        </div>
      )}
    </div>
  );
}

/** What a shipped fix changed: the part of the tasks the issue failed, before it and since. */
export function MeasuredVisual({ measured }: { measured: MeasuredTasks }) {
  const { before, since } = measured;
  const from = before.failed / before.tasks;
  const to = since.failed / since.tasks;
  const points = Number((Math.abs(to - from) * 100).toFixed(1));
  return (
    <div data-issue-measured="">
      <ChangeBar
        title="Tasks it failed since the fix"
        from={from}
        to={to}
        text={rateText}
        words={["Before the fix", "Since the fix"]}
        change={points === 0 ? null : `${points} pts`}
        good={to <= from}
        scale={Math.max(from, to)}
      />
    </div>
  );
}
