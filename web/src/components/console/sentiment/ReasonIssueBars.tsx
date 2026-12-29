"use client";

import { cn } from "@ratel/design-system/cn";
import { usePeek } from "@ratel/design-system/panel";
import { Skeleton } from "@ratel/design-system/states";
import { Tooltip } from "@ratel/design-system/tooltip";
import { ChevronRight } from "lucide-react";
import { Suspense, use, useId, useState } from "react";
import { IssueLink } from "@/components/console/health/focused/IssueLink";
import { NO_CAUSE_LABEL, percent, plural } from "@/components/console/sentiment/copy";
import { ReasonBar, ReasonStatuses } from "@/components/console/sentiment/ReasonBars";
import { Grow } from "@/components/console/sentiment/reveal";
import { SeeMoreList } from "@/components/console/turn-panel/SeeMoreList";
import type { useTurnPanel } from "@/components/console/turn-panel/useTurnPanel";
import { DEFAULT_PROBLEM_THRESHOLDS } from "@/lib/readings/trace-problems/thresholds";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import type { NoIssueReason } from "@/lib/views/health/task-issues/model";
import type { IssuesByReason } from "@/lib/views/health/task-issues/reason-issues";
import { CAUSE_LABEL } from "@/lib/views/traces/sentiment/page-kinds";
import {
  type ReasonChoiceView,
  type ReasonGroupView,
  restKey,
  rootCauseKey,
} from "@/lib/views/traces/sentiment/page-links";
import { ROOT_CAUSE_PEEK } from "@/lib/views/traces/sentiment/page-paths";
import { TASKS_STEP, TaskItem } from "./RootCauseDetail";

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-focus";
const COLUMNS =
  "grid grid-cols-[1rem_minmax(8rem,14rem)_1fr_3rem_3rem] items-center gap-3 max-sm:grid-cols-[1rem_minmax(6rem,9rem)_1fr_2.5rem]";

/**
 * Why tasks fail, on Agent health: one bar per reason, and under it the issues of the Issues list
 * that explain it, then its tasks in no issue. An issue opens the list's own panel. The reason
 * with the most tasks starts open; the bars show at once, and the issues when they are matched.
 */
export function ReasonIssueBars({
  statuses,
  reasons,
  groups,
  issues,
}: {
  statuses: readonly ReasonChoiceView[];
  reasons: readonly ReasonChoiceView[];
  groups: readonly ReasonGroupView[];
  issues: Promise<IssuesByReason | null>;
}) {
  // A filter can leave a reason with no task: only the ones with tasks have a bar.
  const byKey = new Map(groups.map((group) => [group.key, group]));
  const shown = reasons.flatMap((reason) => {
    const group = byKey.get(reason.key);
    return group ? [{ ...reason, tasks: group.tasks, group }] : [];
  });
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});
  const most = Math.max(1, ...shown.map((reason) => reason.tasks));
  const total = shown.reduce((sum, reason) => sum + reason.tasks, 0);
  const id = useId();
  return (
    <div className="flex flex-col gap-4" data-root-cause-reasons="issues">
      <ReasonStatuses statuses={statuses} />
      <ul aria-label="Reasons" className="flex flex-col gap-1">
        {shown.map((reason, at) => {
          const open = toggled[reason.key] ?? at === 0;
          return (
            <li key={reason.key} data-reason={reason.key}>
              <Tooltip content={reason.meaning ?? reason.label}>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={`${id}-${at}`}
                  onClick={() => setToggled({ ...toggled, [reason.key]: !open })}
                  className={cn(
                    COLUMNS,
                    "w-full rounded-md px-2 py-1.5 text-left text-ui transition-colors duration-120 hover:bg-hover",
                    FOCUS,
                  )}
                >
                  <ChevronRight
                    aria-hidden
                    className={cn(
                      "size-3.5 text-fg-subtle transition-transform duration-200 motion-reduce:transition-none",
                      open && "rotate-90",
                    )}
                  />
                  <span className="truncate text-fg">{reason.label}</span>
                  <ReasonBar reason={reason} most={most} />
                  <span className="text-right text-fg tabular-nums">
                    {formatCount(reason.tasks)}
                  </span>
                  <span className="text-right text-xs text-fg-subtle tabular-nums max-sm:hidden">
                    {percent(total === 0 ? 0 : reason.tasks / total)}
                  </span>
                </button>
              </Tooltip>
              <div id={`${id}-${at}`} inert={!open}>
                <Grow shown={open}>
                  <Suspense fallback={<Skeleton className="my-1 ml-9 h-8" />}>
                    <IssuesOfReason issues={issues} group={reason.group} />
                  </Suspense>
                </Grow>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const LINE = "flex min-h-8 items-center justify-between gap-3 py-1 pr-2 pl-9 sm:pr-17";

function IssuesOfReason({
  issues,
  group,
}: {
  issues: Promise<IssuesByReason | null>;
  group: ReasonGroupView;
}) {
  const peek = usePeek(ROOT_CAUSE_PEEK);
  const read = use(issues);
  const own = read?.[group.key];
  // The issues could not be read: the root causes of the reason stand in for them.
  if (!own)
    return (
      <ul className="pb-2" data-reason-causes="">
        {group.rows.map((row) => (
          <li key={row.key} className={LINE}>
            <button
              type="button"
              onClick={() => peek.open(rootCauseKey(group, row))}
              className={cn("truncate rounded-sm text-ui text-fg hover:underline", FOCUS)}
            >
              {row.cause ? CAUSE_LABEL[row.cause] : NO_CAUSE_LABEL}
              {row.toolName ? ` · ${row.toolName}` : null}
            </button>
            <span className="shrink-0 text-ui text-fg-muted tabular-nums">
              {formatCount(row.tasks)}
            </span>
          </li>
        ))}
      </ul>
    );
  return (
    <ul className="pb-2" data-reason-issues="">
      {own.issues.map((issue) => (
        <li key={issue.id} className={LINE}>
          <IssueLink id={issue.id} href={issue.href} className="truncate">
            {issue.title}
          </IssueLink>
          <span className="shrink-0 text-ui text-fg-muted tabular-nums">
            {formatCount(issue.tasks)}
          </span>
        </li>
      ))}
      {own.rest > 0 ? (
        <li className={LINE}>
          <button
            type="button"
            onClick={() => peek.open(restKey(group))}
            className={cn("rounded-sm text-ui text-fg-muted hover:text-fg hover:underline", FOCUS)}
            data-reason-rest=""
          >
            {NO_SHARED_ISSUE}
          </button>
          <span className="shrink-0 text-ui text-fg-muted tabular-nums">
            {formatCount(own.rest)}
          </span>
        </li>
      ) : null}
    </ul>
  );
}

/** The line for a reason's tasks that no issue of the list explains. */
export const NO_SHARED_ISSUE = "No shared issue found";

const WHY: Readonly<Record<NoIssueReason, string>> = {
  few_sessions: `The error was seen in fewer than ${DEFAULT_PROBLEM_THRESHOLDS.minIssueSessions} sessions`,
  not_listed: "The error is too small or too unclear to be an issue",
  no_failed_call: "No failed call that other tasks share",
};

/** A reason's tasks that no issue explains, newest first, each opening its turns in this panel. */
export function RestTasks({
  issues,
  group,
  now,
  onOpenTurn,
}: {
  issues: Promise<IssuesByReason | null>;
  group: ReasonGroupView;
  now: string;
  onOpenTurn: ReturnType<typeof useTurnPanel>["onOpen"];
}) {
  const own = use(issues)?.[group.key];
  const examples = new Map(
    group.rows.flatMap((row) => row.examples).map((example) => [example.taskId, example]),
  );
  const tasks = (own?.restTaskIds ?? []).flatMap((taskId) => examples.get(taskId) ?? []);
  const rest = own?.rest ?? 0;
  return (
    <section className="flex flex-col gap-3" aria-label="Tasks" data-reason-rest-tasks="">
      <p className="text-sm text-fg">{group.meaning}</p>
      <ul className="flex flex-col gap-1" aria-label="Why no issue" data-reason-rest-why="">
        {(own?.restWhy ?? []).map(({ why, tasks: count }) => (
          <li key={why} className="flex items-baseline justify-between gap-3 text-ui text-fg-muted">
            <span>{WHY[why]}</span>
            <span className="shrink-0 tabular-nums">{plural(count, "task")}</span>
          </li>
        ))}
      </ul>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold text-fg">Tasks</h3>
        <span className="text-xs text-fg-subtle">
          {rest > tasks.length
            ? `The newest ${formatCount(tasks.length)} of ${plural(rest, "task")}`
            : plural(tasks.length, "task")}
        </span>
      </div>
      <SeeMoreList items={tasks} itemKey={(example) => example.taskId} step={TASKS_STEP}>
        {(example) => <TaskItem example={example} now={now} onOpenTurn={onOpenTurn} />}
      </SeeMoreList>
    </section>
  );
}
