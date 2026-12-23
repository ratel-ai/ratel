"use client";

import { Disclosure } from "@ratel/design-system/disclosure";
import { percent, plural } from "@/components/console/sentiment/copy";
import { TASKS_STEP, TaskItem } from "@/components/console/sentiment/RootCauseDetail";
import { SeeMoreList } from "@/components/console/turn-panel/SeeMoreList";
import type { useTurnPanel } from "@/components/console/turn-panel/useTurnPanel";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import type { TaskIssueRow } from "@/lib/views/health/task-issues/view";
import type { TaskExampleView } from "@/lib/views/traces/sentiment/page-links";

/**
 * How an issue hurts tasks, first in its panel: its part of the failed and of the slowed-down
 * tasks, what a fix can gain at most (or what the shipped fix changed), and the tasks themselves,
 * each opening as Root cause analysis opens it.
 */
export function IssueTasks({
  row,
  totals,
  now,
  onOpenTurn,
}: {
  /** A row that hurt a task (`hurtsTasks`). */
  row: TaskIssueRow;
  /** Every failed and slowed-down task of the window. */
  totals: { failed: number; slowed: number };
  now: string;
  onOpenTurn: ReturnType<typeof useTurnPanel>["onOpen"];
}) {
  return (
    <section
      className="flex flex-col gap-3 border-b border-line pb-5"
      aria-label="Tasks"
      data-issue-tasks={row.id}
    >
      <dl className="flex flex-wrap gap-x-10 gap-y-3">
        {row.failed > 0 ? (
          <Share
            value={row.failedShare}
            label="of failed tasks"
            detail={`${formatInteger(row.failed)} of ${formatInteger(totals.failed)}`}
          />
        ) : null}
        {row.slowed > 0 ? (
          <Share
            value={row.slowedShare}
            label="of slowed-down tasks"
            detail={`${formatInteger(row.slowed)} of ${formatInteger(totals.slowed)}`}
          />
        ) : null}
      </dl>
      {row.measured ? (
        <p className="text-sm text-fg" data-issue-measured="">
          {row.measured}
        </p>
      ) : row.gain ? (
        <p className="text-sm text-fg" data-issue-gain="">
          <span className="font-medium">Fix this:</span>{" "}
          {row.gain.replace(/^./, (letter) => letter.toLowerCase())}
        </p>
      ) : null}
      <div className="flex flex-col gap-1">
        <Tasks
          title={`Failed ${plural(row.failed, "task")}`}
          count={row.failed}
          tasks={row.tasks.failed}
          kind="failed"
          now={now}
          onOpenTurn={onOpenTurn}
        />
        <Tasks
          title={`Slowed down ${plural(row.slowed, "task")}`}
          count={row.slowed}
          tasks={row.tasks.slowed}
          kind="slowed"
          now={now}
          onOpenTurn={onOpenTurn}
        />
        {row.also > 0 ? (
          <p className="pl-1 text-ui text-fg-muted" data-issue-also="">
            {`Also seen in ${plural(row.also, "task")} that it did not fail or slow down.`}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function Share({ value, label, detail }: { value: number; label: string; detail: string }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="text-xs text-fg-subtle">
        {label} <span className="tabular-nums">({detail})</span>
      </dt>
      <dd className="text-xl font-medium text-fg tabular-nums">
        {value > 0 && value < 0.005 ? "<1%" : percent(value)}
      </dd>
    </div>
  );
}

function Tasks({
  title,
  count,
  tasks,
  kind,
  now,
  onOpenTurn,
}: {
  title: string;
  count: number;
  tasks: readonly TaskExampleView[];
  kind: "failed" | "slowed";
  now: string;
  onOpenTurn: ReturnType<typeof useTurnPanel>["onOpen"];
}) {
  if (count === 0) return null;
  if (tasks.length === 0) return <p className="pl-1 text-ui text-fg-muted">{title}.</p>;
  return (
    <div data-issue-task-list={kind}>
      <Disclosure
        title={title}
        hint={
          count > tasks.length ? `The newest ${formatInteger(tasks.length)} are listed` : undefined
        }
      >
        <SeeMoreList items={tasks} itemKey={(task) => task.taskId} step={TASKS_STEP}>
          {(task) => <TaskItem example={task} now={now} onOpenTurn={onOpenTurn} />}
        </SeeMoreList>
      </Disclosure>
    </div>
  );
}
