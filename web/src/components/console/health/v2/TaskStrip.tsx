import { cn } from "@ratel/design-system/cn";
import { ArrowRight, CircleCheck } from "lucide-react";
import Link from "next/link";
import { formatHallucinationRate } from "@/components/console/hallucinations/copy";
import { RING_CIRCUMFERENCE, RING_SIZE, RingArc } from "@/components/console/health/v2/ring";
import { percent, plural, STATUS_COLOR } from "@/components/console/sentiment/copy";
import { RootCauseLink } from "@/components/console/sentiment/RootCausesHost";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import { windowPhrase } from "@/lib/readings/trace-signals/view";
import { NONE_FOUND, TRUSTWORTHY } from "@/lib/views/health/hallucinations/clean";
import type { HallucinationRateCard } from "@/lib/views/health/hallucinations/rate-card";
import type { TaskCompletionCard } from "@/lib/views/health/root-causes/completion-card";
import { TASK_FILTER_LABEL, TASK_FILTER_MEANING } from "@/lib/views/traces/sentiment/page-kinds";

const LINK =
  "rounded-sm underline-offset-4 outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus";

const ROW = "flex h-8 items-center gap-2 text-ui";

/**
 * What the window's tasks came to, beside the score: a bar where only what went wrong has a
 * color, the count of each status, and, in a card of its own under them, the hallucinations when
 * detection is on. The statuses that
 * need explaining open Root cause analysis, a panel, narrowed to them.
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
    <div className="flex flex-col gap-4">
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
          See root causes
          <ArrowRight aria-hidden className="size-3" />
        </RootCauseLink>
      </div>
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
      <ul aria-label="Tasks by status" className="divide-y divide-line">
        {card.statuses.map((status) => {
          const cells = (
            <>
              <span
                aria-hidden
                className={cn("size-2 shrink-0 rounded-[2px]", swatch(status.filter))}
              />
              <span className="min-w-0 flex-1 truncate">{TASK_FILTER_LABEL[status.filter]}</span>
              <span className="font-medium text-fg tabular-nums">{formatCount(status.tasks)}</span>
              <span className="w-10 text-right text-fg-subtle tabular-nums">
                {percent(status.share)}
              </span>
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

/** Normal is silent: a completed task is gray. */
function swatch(filter: TaskCompletionCard["statuses"][number]["filter"]): string {
  return filter === "completed" ? "bg-mark" : STATUS_COLOR[filter].bg;
}

/**
 * Hallucinations in a card of their own, under the tasks: the share of turns with at least one,
 * as a turquoise ring with only that share in its middle. Before a reading, or where nothing
 * could be checked, a line says why there is no share; a window without any says so.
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
  const rate = formatHallucinationRate(card.rate);
  return (
    <Link
      href={card.href}
      className={cn(
        "flex items-center gap-4 rounded-lg border border-line bg-app p-3 text-ui text-fg-muted outline-none hover:border-line-strong focus-visible:ring-2 focus-visible:ring-focus",
      )}
      data-health-hallucination-rate=""
      data-health-hallucination-open=""
    >
      {measured ? (
        <span
          role="img"
          aria-label={`Turns with hallucinations: ${rate}`}
          className="relative size-20 shrink-0"
          data-health-hallucination-ring=""
        >
          <svg viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} className="size-full -rotate-90">
            <RingArc
              length={RING_CIRCUMFERENCE}
              offset={0}
              pointed={false}
              className="stroke-line"
            />
            {card.rate ? (
              <RingArc
                length={Math.max(1, card.rate * RING_CIRCUMFERENCE)}
                offset={0}
                pointed={false}
                className="stroke-chart-3"
              />
            ) : null}
          </svg>
          <span className="absolute inset-0 flex items-center justify-center text-xs font-semibold text-fg tabular-nums">
            {rate}
          </span>
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-1 text-fg">
          Turns with hallucinations
          <ArrowRight aria-hidden className="size-3 text-fg-subtle" />
        </span>
        {clean ? (
          <span
            className="inline-flex items-center gap-1.5 text-xs text-fg-subtle"
            data-health-hallucination-clean=""
          >
            <CircleCheck aria-hidden className="size-3.5 text-success" />
            {card.byNameOnly ? NONE_FOUND : TRUSTWORTHY}
          </span>
        ) : measured ? null : (
          <span className="text-xs text-fg-subtle">{hint}</span>
        )}
      </span>
    </Link>
  );
}
