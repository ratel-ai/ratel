import { StatusDot } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import type { Column, SortDirection } from "@ratel/design-system/data-table";
import { costLabel } from "@/lib/synthesis/traces/v2/cost-label";
import { formatDuration, formatInteger } from "@/lib/synthesis/traces/v2/format";
import { experimentLabel } from "@/lib/synthesis/traces/v2/logs";
import { TURN_NOUN as noun } from "@/lib/synthesis/traces/v2/run-noun";
import { RUN_STATUS_LABEL, RUN_STATUS_TONE, type RunRow } from "@/lib/synthesis/traces/v2/runs";
import { RelativeTime, ToolBadges, TruncatedText } from "./cells";

export type RunSort = "started" | "duration" | "tokens" | "cost";

/**
 * The columns of a list of turns: the Turns tab, and the turns an RQL query gives (Explore).
 * Without `sortHref` no header sorts.
 */
export function runColumns({
  now,
  sortHref,
  showExperiment = false,
}: {
  now: string;
  sortHref?: (id: RunSort) => (direction: SortDirection) => string;
  showExperiment?: boolean;
}): Column<RunRow>[] {
  return [
    {
      id: "status",
      header: "Status",
      width: "7.5rem",
      hiddenBelow: "md",
      // A finished turn is the usual case: quiet. A failed or unfinished one speaks.
      cell: (row) =>
        row.status === "completed" ? (
          <span className="text-fg-subtle">{RUN_STATUS_LABEL.completed}</span>
        ) : (
          <StatusDot
            tone={RUN_STATUS_TONE[row.status]}
            label={RUN_STATUS_LABEL[row.status]}
            className={cn(row.status === "failed" && "font-medium text-danger")}
          />
        ),
    },
    {
      id: "run",
      header: noun.one,
      // The flexible column: it takes the room left and truncates inside it.
      // A phone keeps the turn and when it started; the rest is in its Panel.
      className: "w-full max-w-0 min-w-32",
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2">
          {/* The status column is hidden on a phone, so an exception moves here. */}
          {row.status === "completed" ? null : (
            <StatusDot
              tone={RUN_STATUS_TONE[row.status]}
              label={RUN_STATUS_LABEL[row.status]}
              className={cn(
                "shrink-0 md:hidden",
                row.status === "failed" && "font-medium text-danger",
              )}
            />
          )}
          <TruncatedText text={row.title} className="font-medium text-fg" />
        </span>
      ),
    },
    {
      id: "started",
      header: "Started",
      width: "8.5rem",
      sortHref: sortHref?.("started"),
      defaultDirection: "desc",
      cell: (row) => <RelativeTime value={row.startedAt} now={now} />,
    },
    {
      id: "duration",
      header: "Duration",
      hiddenBelow: "md",
      align: "right",
      width: "6.5rem",
      sortHref: sortHref?.("duration"),
      cell: (row) => formatDuration(row.durationMs),
    },
    {
      id: "tools",
      header: "Tools",
      hiddenBelow: "md",
      className: "max-w-56",
      cell: (row) => <ToolBadges tools={row.tools} max={1} />,
    },
    {
      id: "tokens",
      header: "Tokens",
      hiddenBelow: "md",
      align: "right",
      width: "6.5rem",
      sortHref: sortHref?.("tokens"),
      cell: (row) => formatInteger(row.tokens),
    },
    {
      id: "cost",
      header: "Cost",
      hiddenBelow: "md",
      align: "right",
      width: "6rem",
      sortHref: sortHref?.("cost"),
      cell: (row) => costLabel(row.costUsd, row.unpricedCalls ?? 0),
    },
    ...(showExperiment
      ? [
          {
            id: "experiment",
            header: "Experiment",
            hiddenBelow: "md" as const,
            width: "12rem",
            className: "max-w-48",
            cell: (row: RunRow) => (
              <TruncatedText
                text={
                  experimentLabel({ experimentName: row.experiment, experimentArm: row.variant }) ??
                  ""
                }
                className="text-fg-muted"
              />
            ),
          } satisfies Column<RunRow>,
        ]
      : []),
  ];
}
