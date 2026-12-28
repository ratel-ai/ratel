import { StatusDot } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import type { Column } from "@ratel/design-system/data-table";
import { ArrowRight } from "lucide-react";
import { RelativeTime, TruncatedText } from "@/components/console/traces/cells";
import { formatDuration, formatInteger, formatMoney } from "@/lib/synthesis/traces/v2/format";
import type { SessionListRow, SessionStatus } from "@/lib/synthesis/traces/v2/sessions-list";

export const SESSION_STATUS_LABEL: Readonly<Record<SessionStatus, string>> = {
  active: "Active",
  failed: "Failed",
  completed: "Completed",
};
const SESSION_STATUS_TONE = { active: "info", failed: "danger", completed: "success" } as const;

const NOT_CAPTURED = "Not captured";

/**
 * The columns of a list of sessions: the Sessions tab, and the sessions an RQL query gives
 * (Explore). The conversation first, by its first message, then how it ended, its size, when it
 * started and was last active. A finished session says so quietly; a failed one in color.
 */
export function sessionColumns({
  now,
  emptyMessage = NOT_CAPTURED,
}: {
  now: string;
  /** What a session without a message reads as; "Not captured" by default. */
  emptyMessage?: string;
}): Column<SessionListRow>[] {
  return [
    {
      id: "first",
      header: "First message",
      // The flexible column: it takes the room left and truncates inside it.
      // A minimum, so the narrower columns never squeeze the conversation to an ellipsis.
      className: "w-full max-w-0 min-w-32 h-10",
      cell: (row) => <ConversationCell row={row} emptyMessage={emptyMessage} />,
    },
    {
      id: "status",
      header: "Status",
      hiddenBelow: "md",
      className: "whitespace-nowrap",
      cell: (row) =>
        row.status === "completed" ? (
          <span className="text-fg-subtle">{SESSION_STATUS_LABEL.completed}</span>
        ) : (
          <StatusDot
            tone={SESSION_STATUS_TONE[row.status]}
            label={SESSION_STATUS_LABEL[row.status]}
            className={cn(row.status === "failed" && "font-medium text-danger")}
          />
        ),
    },
    {
      id: "turns",
      header: "Turns",
      align: "right",
      hiddenBelow: "sm",
      // One turn is the usual case: only a longer conversation stands out.
      cell: (row) => (
        <span className={row.turns > 1 ? "font-medium text-fg" : "text-fg-faint"}>
          {formatInteger(row.turns)}
        </span>
      ),
    },
    {
      id: "duration",
      header: "Duration",
      align: "right",
      hiddenBelow: "md",
      className: "whitespace-nowrap text-fg-muted",
      cell: (row) => formatDuration(row.durationMs),
    },
    {
      id: "tokens",
      header: "Tokens",
      align: "right",
      hiddenBelow: "lg",
      className: "text-fg-muted",
      cell: (row) => formatInteger(row.tokens),
    },
    {
      id: "cost",
      header: "Cost",
      align: "right",
      hiddenBelow: "md",
      className: "text-fg-muted",
      cell: (row) => formatMoney(row.costUsd),
    },
    {
      id: "started",
      header: "Started",
      hiddenBelow: "lg",
      className: "whitespace-nowrap text-fg-muted",
      cell: (row) => <RelativeTime value={row.startedAt} now={now} />,
    },
    {
      id: "updated",
      header: "Last update",
      className: "whitespace-nowrap",
      cell: (row) => <RelativeTime value={row.lastActivityAt} now={now} />,
    },
  ];
}

/** What was asked first and, when the conversation moved on, what was asked last. */
function ConversationCell({ row, emptyMessage }: { row: SessionListRow; emptyMessage: string }) {
  const last =
    row.lastTurn !== null && row.lastTurn.trim() !== row.firstMessage?.trim() ? row.lastTurn : null;
  return (
    <span className="flex min-w-0 items-center gap-2" data-session-status={row.status}>
      {/* The status column folds away on a phone, so an exception moves here. */}
      {row.status === "completed" ? null : (
        <StatusDot
          tone={SESSION_STATUS_TONE[row.status]}
          label={SESSION_STATUS_LABEL[row.status]}
          className={cn("shrink-0 md:hidden", row.status === "failed" && "font-medium text-danger")}
        />
      )}
      <span className={cn("min-w-0", last && "md:max-w-[55%] md:shrink-0")}>
        <TruncatedText
          text={row.firstMessage ?? emptyMessage}
          className={row.firstMessage ? "font-medium text-fg" : "text-fg-subtle"}
        />
      </span>
      {last ? (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-fg-subtle max-md:hidden">
          <ArrowRight aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0" />
          <span className="sr-only">Last turn: </span>
          <TruncatedText text={last} className="flex-1" />
        </span>
      ) : null}
    </span>
  );
}
