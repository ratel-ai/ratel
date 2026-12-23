"use client";

import { type Column, DataTable, type TableSort } from "@ratel/design-system/data-table";
import { Panel, usePeek } from "@ratel/design-system/panel";
import { Section } from "@ratel/design-system/section";
import { CircleAlert, CircleSlash, ListChecks } from "lucide-react";
import { useState } from "react";
import { NounTitle } from "@/components/console/health/v2/NounTitle";
import { percent, plural } from "@/components/console/sentiment/copy";
import { IssuePanelBody } from "@/components/console/session-issues/PanelBody";
import { PROBLEM_GROUP_LABELS } from "@/lib/readings/trace-problems/groups";
import { formatInteger, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { MissingAbilityRow } from "@/lib/views/health/missing-abilities/model";
import type { IssueFixLink } from "@/lib/views/health/session-issues/fix-links";
import type { TaskIssueRow, TaskIssuesView } from "@/lib/views/health/task-issues/view";

type SortBy = "failed" | "slowed";

const count = (value: number) =>
  value === 0 ? (
    <span className="text-fg-subtle">0</span>
  ) : (
    <span className="font-medium text-fg tabular-nums">{formatInteger(value)}</span>
  );

/** "2 failed tasks and 61 slowed-down tasks have no issue here." Null when every one has an issue. */
export function withoutIssue(none: TaskIssuesView["none"]): string | null {
  const parts = [
    ...(none.failed > 0 ? [plural(none.failed, "failed task")] : []),
    ...(none.slowed > 0 ? [plural(none.slowed, "slowed-down task")] : []),
  ];
  if (parts.length === 0) return null;
  return `${parts.join(" and ")} ${none.failed + none.slowed === 1 ? "has" : "have"} no issue here.`;
}

/**
 * The issues that failed or slowed down the window's tasks: missing abilities and session issues in
 * one table, most failed tasks first. Each opens in the Panel (`?peek=<issue id>`), and so does a
 * link to an issue of the list that hurt no task: it is not a row here.
 */
export function TaskIssueList({
  view,
  fixLinks,
  tokensMeasured,
  now,
}: {
  view: TaskIssuesView;
  fixLinks: Readonly<Record<string, IssueFixLink>>;
  tokensMeasured: boolean;
  now: string;
}) {
  const [sort, setSort] = useState<TableSort & { id: SortBy }>({
    id: "failed",
    direction: "desc",
  });
  const peek = usePeek();
  const other: SortBy = sort.id === "failed" ? "slowed" : "failed";
  const way = sort.direction === "desc" ? 1 : -1;
  const rows = [...view.rows].sort(
    (a, b) => way * (b[sort.id] - a[sort.id]) || b[other] - a[other],
  );
  const open = [...rows, ...view.others].find((row) => row.id === peek.id) ?? null;
  // The last row's body while the panel animates out.
  const [shown, setShown] = useState<TaskIssueRow | null>(open);
  if (open && open !== shown) setShown(open);
  const index = open ? rows.indexOf(open) : -1;
  const step = (by: 1 | -1) => {
    const next = rows[index + by];
    if (next) peek.open(next.id);
  };
  const columns: Column<TaskIssueRow>[] = [
    {
      id: "issue",
      header: "Issue",
      className: "w-full max-w-0 min-w-32",
      cell: (row) => {
        const Icon = row.ability ? CircleSlash : CircleAlert;
        return (
          <span className="flex min-w-0 items-center gap-2.5 py-1.5" data-task-issue={row.id}>
            <Icon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-fg-muted" />
            <span className="truncate font-medium text-fg">{row.title}</span>
          </span>
        );
      },
    },
    {
      id: "failed",
      header: "Failed tasks",
      align: "right",
      width: "7rem",
      onSort: (direction) => setSort({ id: "failed", direction }),
      cell: (row) => count(row.failed),
    },
    {
      id: "share",
      header: "Share of failed",
      align: "right",
      width: "8rem",
      hiddenBelow: "md",
      cell: (row) => (
        <span className="text-fg-muted tabular-nums">
          {row.failed === 0 ? "–" : percent(row.failedShare)}
        </span>
      ),
    },
    {
      id: "slowed",
      header: "Slowed down",
      align: "right",
      width: "7.5rem",
      hiddenBelow: "sm",
      onSort: (direction) => setSort({ id: "slowed", direction }),
      cell: (row) => count(row.slowed),
    },
  ];
  const rest = withoutIssue(view.none);
  const list = (
    <Section
      title={<NounTitle icon={ListChecks}>Issues behind failed tasks</NounTitle>}
      description={[
        `${plural(view.failed, "task")} failed and ${plural(view.slowed, "task")} needed a retry or a correction.`,
        ...(rest ? [rest] : []),
        ...(view.partial
          ? ["Only the newest part of the window was read: these numbers are partial."]
          : []),
      ].join(" ")}
    >
      <div className="overflow-hidden rounded-lg border border-line" data-task-issues="">
        <DataTable
          caption="Issues that failed or slowed down tasks"
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          sort={sort}
          selectedKey={open?.id ?? null}
          onRowOpen={(row) => peek.open(row.id)}
        />
      </div>
    </Section>
  );
  return (
    <>
      {rows.length > 0 ? list : null}
      <Panel
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) peek.close();
        }}
        closeOnOutsideClick
        title={shown?.title ?? ""}
        subtitle={
          shown
            ? `${PROBLEM_GROUP_LABELS[shown.group]} · ${plural(shown.sessions, "session")}`
            : undefined
        }
        onPrevious={index > 0 ? () => step(-1) : undefined}
        onNext={index >= 0 && index < rows.length - 1 ? () => step(1) : undefined}
      >
        {shown?.ability ? <MissingAbilityBody row={shown.ability} /> : null}
        {shown?.issue ? (
          <IssuePanelBody
            projectId={view.projectId}
            issue={shown.issue}
            days={view.windowDays}
            now={now}
            tokensMeasured={tokensMeasured}
            fix={fixLinks[shown.id] ?? null}
          />
        ) : null}
      </Panel>
    </>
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

/** One missing ability: what happened, and what to change. */
export function MissingAbilityBody({ row }: { row: MissingAbilityRow }) {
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
      <Block title="Fix">
        <p className="text-sm text-fg">{row.suggestion.what}</p>
        <ol className="list-decimal pl-5 text-ui text-fg">
          {row.suggestion.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </Block>
    </div>
  );
}
