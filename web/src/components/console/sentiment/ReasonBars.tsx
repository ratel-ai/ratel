import { cn } from "@ratel/design-system/cn";
import { LinkPending } from "@ratel/design-system/link-pending";
import { SELECTION_SCOPE, selectionLink } from "@ratel/design-system/link-selection";
import { Tooltip } from "@ratel/design-system/tooltip";
import Link from "next/link";
import { percent, STATUS_COLOR } from "@/components/console/sentiment/copy";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import type { ReasonChoiceView } from "@/lib/views/traces/sentiment/page-links";

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-focus";

/**
 * The reasons as a bar chart: every reason, the reasons tasks were not
 * completed, or the friction before tasks completed after it (a switch), then
 * one bar per reason, longest first within each result, colored by the
 * result it explains (the colors of Task completion). A bar narrows the
 * root causes below to its reason; picking it again lets it go. A status or a
 * bar picked takes the selection at once, and the region around it dims while
 * it reloads.
 */
export function ReasonBars({
  statuses,
  reasons,
}: {
  statuses: readonly ReasonChoiceView[];
  reasons: readonly ReasonChoiceView[];
}) {
  if (statuses[0]?.tasks === 0) return null;
  const most = Math.max(1, ...reasons.map((reason) => reason.tasks));
  const total = reasons.reduce((sum, reason) => sum + reason.tasks, 0);
  return (
    <div className="flex flex-col gap-4" data-root-cause-reasons="">
      <ReasonStatuses statuses={statuses} />
      <ul aria-label="Reasons" className={cn("flex flex-col gap-1", SELECTION_SCOPE)}>
        {reasons.map((reason) => (
          <li key={reason.key}>
            <Tooltip content={reason.meaning ?? reason.label}>
              <Link
                href={reason.href}
                scroll={false}
                aria-current={reason.active ? "true" : undefined}
                className={cn(
                  "grid grid-cols-[minmax(8rem,14rem)_1fr_3rem_3rem] items-center gap-3 rounded-md px-2 py-1.5 text-ui transition-colors duration-120 max-sm:grid-cols-[minmax(6rem,9rem)_1fr_2.5rem]",
                  FOCUS,
                  reason.active ? "bg-segment shadow-control" : "hover:bg-hover",
                  selectionLink(reason.active),
                )}
              >
                <LinkPending reach="region" />
                <span className={cn("truncate", reason.active ? "font-medium text-fg" : "text-fg")}>
                  {reason.label}
                </span>
                <ReasonBar reason={reason} most={most} />
                <span className="text-right text-fg tabular-nums">{formatCount(reason.tasks)}</span>
                <span className="text-right text-xs text-fg-subtle tabular-nums max-sm:hidden">
                  {percent(total === 0 ? 0 : reason.tasks / total)}
                </span>
              </Link>
            </Tooltip>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Every reason, not completed, or completed after friction: a switch over the bars. */
export function ReasonStatuses({ statuses }: { statuses: readonly ReasonChoiceView[] }) {
  return (
    <nav
      aria-label="Reasons of"
      className={cn(
        "inline-flex w-fit max-w-full flex-wrap items-center gap-0.5 rounded-md border border-line bg-app p-0.5",
        SELECTION_SCOPE,
      )}
    >
      {statuses.map((status) => (
        <Link
          key={status.key}
          href={status.href}
          scroll={false}
          aria-current={status.active ? "true" : undefined}
          className={cn(
            "inline-flex h-6 items-center gap-1.5 rounded-[4px] px-2 text-ui font-medium whitespace-nowrap transition-colors duration-120",
            FOCUS,
            status.active ? "bg-segment text-fg shadow-control" : "text-fg-muted hover:text-fg",
            selectionLink(status.active),
          )}
        >
          <LinkPending reach="region" />
          {status.key === "not_completed" || status.key === "completed_after_friction" ? (
            <span aria-hidden className={cn("size-2 rounded-[2px]", STATUS_COLOR[status.key].bg)} />
          ) : null}
          {status.label}
          <span className="text-xs text-fg-subtle tabular-nums">{formatCount(status.tasks)}</span>
        </Link>
      ))}
    </nav>
  );
}

/** A reason's tasks against the reason with the most, in the color of the result it explains. */
export function ReasonBar({ reason, most }: { reason: ReasonChoiceView; most: number }) {
  return (
    <span className="h-3 w-full rounded-[3px] bg-raised" aria-hidden>
      <span
        className={cn(
          "block h-full rounded-[3px]",
          reason.result ? STATUS_COLOR[reason.result].bg : "bg-fg-faint",
        )}
        style={{ width: `${Math.max(2, (reason.tasks / most) * 100)}%` }}
      />
    </span>
  );
}
