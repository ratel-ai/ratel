import { PageBody } from "@ratel/design-system/page-header";
import type { ReactNode } from "react";
import { historyLine } from "@/lib/synthesis/traces/v2/history-limit";
import type { TraceTimeWindow } from "@/lib/synthesis/traces/v2/time-range";

/**
 * The body every Traces tab shares (RTL-25), under the header its page draws (the title with the
 * time range picker and Explore at its right, the tabs under it): the tab's summary card (its
 * numbers left of its histogram), then the filter row, then the table. Each slot is in the same
 * place on Sessions, Turns, Spans and Logs; only what fills it is the tab's own.
 */
export function TracesTabLayout({
  notice,
  timeWindow,
  summary,
  filters,
  children,
  after,
}: {
  /** A notice over the summary (a running experiment). */
  notice?: ReactNode;
  /** The tab's window: says when the organization's history limited it. */
  timeWindow: TraceTimeWindow;
  /** The summary card: time control and numbers left of the histogram. */
  summary: ReactNode;
  /** The filter row over the table. */
  filters: ReactNode;
  /** The table, or the tab's empty state. */
  children: ReactNode;
  /** What sits outside the page body: the side panel, the compare bar. */
  after?: ReactNode;
}) {
  const limit = historyLine(timeWindow);
  return (
    <>
      <PageBody wide className="gap-4">
        {notice}
        {limit ? <p className="text-ui text-fg-muted">{limit}</p> : null}
        {summary ? <div data-traces-slot="summary">{summary}</div> : null}
        {filters ? (
          // The filter bar takes the row's free width, so its search and its Filter button stay on one line.
          <div
            data-traces-slot="filters"
            className="flex min-h-9 flex-wrap items-center gap-2 [&_[role=toolbar]]:min-w-0 [&_[role=toolbar]]:flex-1"
          >
            {filters}
          </div>
        ) : null}
        <div data-traces-slot="table" className="flex flex-col gap-3">
          {children}
        </div>
      </PageBody>
      {after}
    </>
  );
}
