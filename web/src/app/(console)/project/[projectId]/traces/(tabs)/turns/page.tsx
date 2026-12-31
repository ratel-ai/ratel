import { Page } from "@ratel/design-system/page-header";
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
import { requestNow } from "@/lib/console/request-now";
import { readTraceHistory } from "@/lib/console/scope/trace-history";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { RunsPageV2, runsHeader } from "../runs-v2";

export const metadata = { title: "Turns" };

type TracesTurnsTabPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<TraceListSearchParams>;
};

/**
 * Traces, Turns tab (RC-503): the second tab, after Sessions. Synchronous: the page draws the
 * Traces header, then the list in its own Suspense; see `../page.tsx` for why a Suspense boundary
 * and not a route `loading.tsx`.
 */
export default function TracesTurnsTabPage({ params, searchParams }: TracesTurnsTabPageProps) {
  const address = Promise.all([params, searchParams]);
  return (
    <Page>
      <TraceNavigationProvider>
        <ConsoleHeader
          title={TRACES_TITLE}
          className={TRACES_HEADER_CLASS}
          tabs={<TracesTabs tab="turns" />}
          actions={
            <Suspense fallback={<TracesActionsSkeleton />}>
              {address.then(async ([{ projectId }, query]) => (
                <TracesHeaderActions
                  {...runsHeader(projectId, query, requestNow(), await readTraceHistory(projectId))}
                />
              ))}
            </Suspense>
          }
        />
        <Suspense fallback={<RunsSkeleton />}>
          {address.then(([{ projectId }, query]) => (
            <RunsPageV2 projectId={projectId} searchParams={query} />
          ))}
        </Suspense>
      </TraceNavigationProvider>
    </Page>
  );
}
