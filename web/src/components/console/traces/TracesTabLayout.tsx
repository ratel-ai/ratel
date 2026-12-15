import { Page, PageBody } from "@ratel/design-system/page-header";
import type { ReactNode } from "react";
import { TracesHeader } from "./TracesHeader";

/**
 * The layout every Traces tab shares (RTL-25): the title with the time range picker and Explore at
 * its right and the tabs under it, then the tab's summary card (its numbers left of its histogram),
 * then the filter row, then the table. Each slot is in the same place on Sessions, Turns, Spans
 * and Logs; only what fills it is the tab's own.
 */
export function TracesTabLayout({
  projectId,
  search,
  explore,
  timePicker,
  notice,
  summary,
  filters,
  children,
  after,
}: {
  projectId: string;
  /** The current query string, with its `?`: the tabs carry it. */
  search: string;
  /** The Explore button, at the header's top right. */
  explore: ReactNode;
  /** The tab's time range picker, at the top right beside Explore (RTL-25). */
  timePicker: ReactNode;
  /** A notice over the summary (a running experiment). */
  notice?: ReactNode;
  /** The summary card: time control and numbers left of the histogram. */
  summary: ReactNode;
  /** The filter row over the table. */
  filters: ReactNode;
  /** The table, or the tab's empty state. */
  children: ReactNode;
  /** What sits outside the page body: the side panel, the compare bar. */
  after?: ReactNode;
}) {
  return (
    <Page>
      <TracesHeader
        projectId={projectId}
        search={search}
        actions={
          <>
            {timePicker}
            {explore}
          </>
        }
      />
      <PageBody wide className="gap-4">
        {notice}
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
    </Page>
  );
}
