"use client";

import { cn } from "@ratel/design-system/cn";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import Link from "next/link";
import { formatRelativeTime, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { TargetCount } from "@/lib/views/agent-feedback/model";

export type TargetRow = TargetCount & {
  /** The page narrowed to this target, or to all of them again when it is the active one. */
  href: string | null;
  active: boolean;
};

const keyOf = ({ target }: TargetRow) =>
  target ? `${target.toolId ? "id" : "name"}:${target.toolId ?? target.name}` : "none";

/** The tools the reports are about, the most reported first. */
export function FeedbackTargets({ rows, now }: { rows: readonly TargetRow[]; now: string }) {
  const columns: Column<TargetRow>[] = [
    {
      id: "tool",
      header: "Tool",
      cell: ({ target, href, active }) =>
        target && href ? (
          <Link
            href={href}
            scroll={false}
            aria-current={active ? "true" : undefined}
            className={cn(
              "font-mono break-all underline-offset-2 hover:underline",
              active ? "font-semibold text-fg" : "text-fg",
            )}
          >
            {target.name}
          </Link>
        ) : (
          <span className="text-fg-muted">No tool named</span>
        ),
    },
    {
      id: "catalog",
      header: "In your catalog",
      width: "9rem",
      hiddenBelow: "sm",
      cell: ({ target }) => (
        <span className="text-fg-muted">{target ? (target.toolId ? "Yes" : "No match") : ""}</span>
      ),
    },
    {
      id: "count",
      header: "Reports",
      align: "right",
      width: "6rem",
      cell: ({ count }) => <span className="tabular-nums">{count.toLocaleString("en-US")}</span>,
    },
    {
      id: "last",
      header: "Last",
      align: "right",
      width: "7rem",
      cell: ({ lastAt }) => (
        <time
          dateTime={lastAt}
          title={formatTimestamp(lastAt)}
          className="whitespace-nowrap text-fg-muted tabular-nums"
        >
          {formatRelativeTime(lastAt, now)}
        </time>
      ),
    },
  ];
  return (
    <DataTable
      caption="Reports by tool"
      columns={columns}
      rows={rows}
      rowKey={keyOf}
      selectedKey={rows.filter(({ active }) => active).map(keyOf)[0] ?? null}
    />
  );
}
