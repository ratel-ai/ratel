"use client";

import { cn } from "@ratel/design-system/cn";
import { SquareArrowOutUpRight } from "lucide-react";
import Link from "next/link";
import { MeasuredVisual, ShareMeter } from "@/components/console/health/focused/TaskVisuals";
import { storyDay } from "@/components/console/health/TurnStory";
import { noRequest, TASKS_STEP } from "@/components/console/sentiment/RootCauseDetail";
import { SeeMoreList } from "@/components/console/turn-panel/SeeMoreList";
import type { useTurnPanel } from "@/components/console/turn-panel/useTurnPanel";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { TaskIssueRow } from "@/lib/views/health/task-issues/view";
import type { TaskExampleView } from "@/lib/views/traces/sentiment/page-links";

/**
 * What an issue does to tasks, over what its panel already shows and in place of none of it: its
 * part of the failed tasks and of those completed after friction, and what its shipped fix changed.
 * What a fix can gain is told with the fix, on Fixes. It lists no task: the panel's traces are the one place to look.
 */
export function IssueTasks({
  row,
  totals,
}: {
  /** A row that hurt a task (`hurtsTasks`). */
  row: TaskIssueRow;
  /** Every failed and slowed-down task of the window. */
  totals: { failed: number; slowed: number };
}) {
  return (
    <section
      className="flex flex-col gap-4 border-b border-line pb-5"
      aria-label="Tasks"
      data-issue-tasks={row.id}
    >
      <div className="flex flex-wrap gap-x-6 gap-y-4">
        {row.failed > 0 ? (
          <ShareMeter
            kind="failed"
            share={row.failedShare}
            count={row.failed}
            total={totals.failed}
          />
        ) : null}
        {row.slowed > 0 ? (
          <ShareMeter
            kind="slowed"
            share={row.slowedShare}
            count={row.slowed}
            total={totals.slowed}
          />
        ) : null}
      </div>
      {row.measured ? <MeasuredVisual measured={row.measured} /> : null}
    </section>
  );
}

/** The newest tasks of an issue, under "Traces" as other issues have them: for a panel with no traces of its own. Each opens at the turn the agent refused in. */
export function TaskTraces({
  tasks,
  now,
  onOpenTurn,
}: {
  tasks: readonly TaskExampleView[];
  now: string;
  onOpenTurn: ReturnType<typeof useTurnPanel>["onOpen"];
}) {
  if (tasks.length === 0) return null;
  return (
    <section aria-label="Traces" className="flex flex-col gap-2" data-issue-task-traces="">
      <h3 className="text-sm font-semibold text-fg">Traces</h3>
      <SeeMoreList items={tasks} itemKey={(task) => task.taskId} step={TASKS_STEP}>
        {(task) => (
          <div
            className="flex items-start justify-between gap-3 border-b border-line py-2.5"
            data-task-trace={task.taskId}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <p
                className={cn(
                  "line-clamp-2 text-ui [overflow-wrap:anywhere]",
                  task.request ? "text-fg" : "text-fg-subtle",
                )}
              >
                {task.request ? <>&ldquo;{task.request}&rdquo;</> : noRequest(task)}
              </p>
              <time
                dateTime={task.startedAt}
                title={formatRelativeTime(task.startedAt, now)}
                className="text-xs text-fg-subtle tabular-nums"
              >
                {storyDay(task.startedAt)}
              </time>
            </div>
            <Link
              href={task.traceHref}
              onClick={onOpenTurn({ turnId: task.turnId, eventId: null })}
              className="inline-flex shrink-0 items-center gap-1 rounded-sm text-ui text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
            >
              <SquareArrowOutUpRight aria-hidden strokeWidth={1.5} className="size-3.5" />
              Open in Traces
            </Link>
          </div>
        )}
      </SeeMoreList>
    </section>
  );
}
