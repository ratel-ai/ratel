"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { Panel } from "@ratel/design-system/panel";
import { PEEK_PARAM } from "@ratel/design-system/peek";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ArchiveButton } from "@/components/console/archive/ArchiveButton";
import { IssueTasks, TaskTraces } from "@/components/console/health/focused/IssueTasks";
import { plural } from "@/components/console/sentiment/copy";
import { IssuePanelBody } from "@/components/console/session-issues/PanelBody";
import type { PanelTurn, useTurnPanel } from "@/components/console/turn-panel/useTurnPanel";
import { PROBLEM_GROUP_LABELS } from "@/lib/readings/trace-problems/groups";
import { formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { MissingAbilityRow } from "@/lib/views/health/missing-abilities/model";
import type { IssueFixLink } from "@/lib/views/health/session-issues/fix-links";
import { hurtsTasks } from "@/lib/views/health/task-issues/model";
import type { TaskIssueRow, TaskIssuesView } from "@/lib/views/health/task-issues/view";

/** What the Issues list knows of the window's tasks, once they are matched. */
export interface ListedTaskIssues {
  view: TaskIssuesView;
  fixLinks: Readonly<Record<string, IssueFixLink>>;
  tokensMeasured: boolean;
  now: string;
  /** The turn the address opens in an issue's panel. */
  turn: PanelTurn | null;
}

/**
 * The Panel of an issue known by the tasks it hurts (`?peek=<issue id>`): what it does to them, then
 * the problem and its fix. A link to an issue of the list that hurt no task opens here too.
 */
export function TaskIssuePanel({
  tasks,
  open,
  turnPanel,
  onArchive,
  onPrevious,
  onNext,
}: {
  tasks: ListedTaskIssues;
  open: TaskIssueRow | null;
  turnPanel: ReturnType<typeof useTurnPanel>;
  /** Archives a stored issue; null when nothing can be archived. */
  onArchive: ((id: string, issue: NonNullable<TaskIssueRow["issue"]>) => void) | null;
  onPrevious?: () => void;
  onNext?: () => void;
}) {
  const { view, now } = tasks;
  // The last row's body while the panel animates out.
  const [shown, setShown] = useState<TaskIssueRow | null>(open);
  if (open && open !== shown) setShown(open);
  const issue = open?.issue ?? null;
  const inTurn = open !== null && turnPanel.inTurn;
  return (
    <Panel
      open={open !== null}
      onOpenChange={(next) => {
        if (!next) turnPanel.close(PEEK_PARAM);
      }}
      closeOnOutsideClick
      size={inTurn ? "wide" : "default"}
      title={inTurn ? turnPanel.title : (shown?.title ?? "")}
      actions={
        inTurn ? (
          turnPanel.actions
        ) : open && issue && onArchive ? (
          <ArchiveButton data-panel-archive="" onClick={() => onArchive(open.id, issue)} />
        ) : null
      }
      subtitle={
        shown && !inTurn
          ? `${PROBLEM_GROUP_LABELS[shown.group]} · ${plural(shown.sessions, "session")}`
          : undefined
      }
      onPrevious={inTurn ? undefined : onPrevious}
      onNext={inTurn ? undefined : onNext}
    >
      {inTurn ? (
        turnPanel.body
      ) : shown ? (
        <div className="flex flex-col gap-5">
          {hurtsTasks(shown) ? <IssueTasks key={shown.id} row={shown} totals={view} /> : null}
          {shown.ability ? (
            <>
              <MissingAbilityBody row={shown.ability} fix={tasks.fixLinks[shown.id] ?? null} />
              <TaskTraces
                key={shown.id}
                tasks={shown.tasks}
                now={now}
                onOpenTurn={turnPanel.onOpen}
              />
            </>
          ) : null}
          {shown.issue ? (
            <IssuePanelBody
              projectId={view.projectId}
              issue={shown.issue}
              days={view.windowDays}
              now={now}
              tokensMeasured={tasks.tokensMeasured}
              fix={tasks.fixLinks[shown.id] ?? null}
            />
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-fg-subtle">{title}</h3>
      {children}
    </section>
  );
}

/** One missing ability: what happened, and the way to its fix. */
export function MissingAbilityBody({
  row,
  fix,
}: {
  row: MissingAbilityRow;
  fix: IssueFixLink | null;
}) {
  return (
    <div className="flex flex-col gap-5" data-issue-panel={row.kind}>
      <Block title="Problem">
        <p className="text-sm text-fg">
          {row.other
            ? "The agent replied that it cannot do what was asked, and its reply names no single ability."
            : `In ${plural(row.tasks, "task")} the agent replied that it cannot ${row.ability ?? "do what was asked"}, and did nothing else.`}
        </p>
        <p className="text-xs text-fg-subtle">Last seen {formatTimestamp(row.lastSeenAt)}</p>
      </Block>
      {fix ? (
        <Block title="Fix">
          <p className="text-sm text-fg">{fix.title}.</p>
          <Link
            href={fix.href}
            prefetch={false}
            className={`${buttonVariants({ variant: "secondary", size: "sm" })} self-start`}
            data-issue-fix={fix.fixId}
          >
            Open the fix
            <ArrowUpRight aria-hidden className="size-3.5" />
          </Link>
        </Block>
      ) : null}
    </div>
  );
}
