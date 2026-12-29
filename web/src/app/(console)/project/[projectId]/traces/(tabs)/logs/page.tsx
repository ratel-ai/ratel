import { Page } from "@ratel/design-system/page-header";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { TraceNavigationProvider } from "@/components/console/traces/navigation";
import { TracesHeaderActions, TracesTabs } from "@/components/console/traces/TracesHeader";
import {
  ListSkeleton,
  TRACES_HEADER_CLASS,
  TRACES_TITLE,
  TracesActionsSkeleton,
} from "@/components/console/traces/TracesSkeletons";
import { requestNow } from "@/lib/console/request-now";
import { readTraceHistory } from "@/lib/console/scope/trace-history";
import type { EventListSearchParams } from "@/lib/synthesis/traces/events-view";
import { searchFromParams } from "@/lib/synthesis/traces/v2/filters";
import { legacyWindowSearch } from "@/lib/synthesis/traces/v2/time-range";
import { LogsPageV2, logsHeader } from "./logs-v2";

export const metadata = { title: "Logs" };

type ScopedTraceLogsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<EventListSearchParams>;
};

/**
 * Synchronous: the page draws the Traces header, then the list in its own Suspense; see
 * `../page.tsx` for why a Suspense boundary and not a route `loading.tsx`.
 */
export default function ScopedTraceLogsPage({ params, searchParams }: ScopedTraceLogsPageProps) {
  const address = Promise.all([params, searchParams]);
  return (
    <Page>
      <TraceNavigationProvider>
        <ConsoleHeader
          title={TRACES_TITLE}
          className={TRACES_HEADER_CLASS}
          tabs={<TracesTabs tab="logs" />}
          actions={
            <Suspense fallback={<TracesActionsSkeleton />}>
              {address.then(async ([{ projectId }, query]) => (
                <TracesHeaderActions
                  {...logsHeader(projectId, query, requestNow(), await readTraceHistory(projectId))}
                />
              ))}
            </Suspense>
          }
        />
        <Suspense fallback={<ListSkeleton />}>
          {address.then(([{ projectId }, query]) => (
            <LogsBody projectId={projectId} query={query} />
          ))}
        </Suspense>
      </TraceNavigationProvider>
    </Page>
  );
}

function LogsBody({ projectId, query }: { projectId: string; query: EventListSearchParams }) {
  // RTL-25: an old link's `?window=` (the Sessions, Spans and Logs timeframe) reads as the same range.
  const moved = legacyWindowSearch(searchFromParams(query));
  if (moved !== null) redirect(`/project/${encodeURIComponent(projectId)}/traces/logs${moved}`);
  return <LogsPageV2 projectId={projectId} searchParams={query} />;
}
