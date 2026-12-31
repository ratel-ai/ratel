import { Page } from "@ratel/design-system/page-header";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { TraceNavigationProvider } from "@/components/console/traces/navigation";
import { TracesHeaderActions, TracesTabs } from "@/components/console/traces/TracesHeader";
import {
  RunsSkeleton,
  TRACES_HEADER_CLASS,
  TRACES_TITLE,
  TracesActionsSkeleton,
} from "@/components/console/traces/TracesSkeletons";
import {
  SessionListPage,
  sessionsHeader,
} from "@/components/console/traces-sessions/SessionListPage";
import { requestNow } from "@/lib/console/request-now";
import { readTraceHistory } from "@/lib/console/scope/trace-history";
import { searchFromParams } from "@/lib/synthesis/traces/v2/filters";
import { legacyWindowSearch } from "@/lib/synthesis/traces/v2/time-range";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";

export const metadata = { title: "Traces" };

type ScopedTracesPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<TraceListSearchParams & { show?: string | string[] }>;
};

type SessionsQuery = Awaited<ScopedTracesPageProps["searchParams"]>;

/**
 * RC-503: the first tab lists sessions only, and Turns has its own tab (`./turns`).
 *
 * Synchronous: the page draws the Traces header (title and tabs at once, the time range picker
 * and Explore in a small Suspense on the address), then the list in its own Suspense, so a click
 * shows the header before any read. A Suspense boundary here rather than a route `loading.tsx`:
 * Next swaps a route's loading file in on every search-param change, so each filter would flash a
 * skeleton, while this boundary stays revealed and the page dims in place as the next view loads.
 */
export default function ScopedTracesPage({ params, searchParams }: ScopedTracesPageProps) {
  const address = Promise.all([params, searchParams]);
  return (
    <Page>
      <TraceNavigationProvider>
        <ConsoleHeader
          title={TRACES_TITLE}
          className={TRACES_HEADER_CLASS}
          tabs={<TracesTabs tab="sessions" />}
          actions={
            <Suspense fallback={<TracesActionsSkeleton />}>
              {address.then(async ([{ projectId }, query]) => (
                <TracesHeaderActions
                  {...sessionsHeader(
                    projectId,
                    query,
                    requestNow(),
                    await readTraceHistory(projectId),
                  )}
                />
              ))}
            </Suspense>
          }
        />
        <Suspense fallback={<RunsSkeleton />}>
          {address.then(([{ projectId }, query]) => (
            <SessionsBody projectId={projectId} query={query} />
          ))}
        </Suspense>
      </TraceNavigationProvider>
    </Page>
  );
}

function SessionsBody({ projectId, query }: { projectId: string; query: SessionsQuery }) {
  // RTL-25: an old link's `?window=` (the Sessions, Spans and Logs timeframe) reads as the same range.
  const moved = legacyWindowSearch(searchFromParams(query));
  if (moved !== null) redirect(`/project/${encodeURIComponent(projectId)}/traces${moved}`);
  return <SessionListPage projectId={projectId} searchParams={query} />;
}
