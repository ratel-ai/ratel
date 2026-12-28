import { StatusDot } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import type { Column, SortDirection } from "@ratel/design-system/data-table";
import { costLabel } from "@/lib/synthesis/traces/v2/cost-label";
import { formatDuration, formatInteger, shortId } from "@/lib/synthesis/traces/v2/format";
import { TURN_NOUN as noun } from "@/lib/synthesis/traces/v2/run-noun";
import { STEP_KIND_LABEL, stepKind, stepTitle } from "@/lib/synthesis/traces/v2/span-kind";
import type { SpanSummaryView } from "@/lib/synthesis/traces/view";
import { RelativeTime, TruncatedText } from "./cells";
import { KIND_DOT } from "./kind";

export type SpanSort = "started" | "duration" | "tokens" | "cost";

/**
 * The columns of a list of spans: the Spans tab, and the spans an RQL query gives (Explore).
 * Without `sortHref` no header sorts.
 */
export function spanColumns({
  now,
  sortHref,
}: {
  now: string;
  sortHref?: (id: SpanSort) => (direction: SortDirection) => string;
}): Column<SpanSummaryView>[] {
  return [
    {
      id: "status",
      header: "Status",
      width: "7.5rem",
      cell: (row) => (
        <StatusDot
          tone={row.statusCode === 2 ? "danger" : "success"}
          label={row.statusCode === 2 ? "Failed" : "Completed"}
        />
      ),
    },
    {
      id: "step",
      header: "Step",
      // Narrow screens scroll the table sideways rather than crush this column.
      className: "w-full max-w-0 min-w-48",
      cell: (row) => {
        const named = {
          ...row,
          operationName: row.operationName,
          attributes: row.toolName ? { "gen_ai.tool.name": row.toolName } : {},
        };
        const kind = stepKind(named);
        return (
          <span className="flex min-w-0 items-center gap-2">
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", KIND_DOT[kind])} />
            <span className="shrink-0 text-fg-subtle">{STEP_KIND_LABEL[kind]}</span>
            <TruncatedText text={stepTitle(named)} className="text-fg" />
          </span>
        );
      },
    },
    {
      id: "run",
      header: noun.one,
      width: "9rem",
      cell: (row) => (
        <span className="font-mono text-xs whitespace-nowrap text-fg-muted">
          {shortId(row.traceId)}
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
      align: "right",
      width: "6.5rem",
      sortHref: sortHref?.("duration"),
      cell: (row) => formatDuration(row.durationMs),
    },
    {
      id: "tokens",
      header: "Tokens",
      align: "right",
      width: "6.5rem",
      sortHref: sortHref?.("tokens"),
      cell: (row) => formatInteger(row.totalTokens),
    },
    {
      id: "cost",
      header: "Cost",
      align: "right",
      width: "6rem",
      sortHref: sortHref?.("cost"),
      cell: (row) => costLabel(row.costUsd, row.unpriced ? 1 : 0),
    },
  ];
}
