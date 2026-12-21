import { Page } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { traceDescription } from "@/components/console/traces/trace-description";
import { TraceSkeleton } from "@/components/console/traces/TracesSkeletons";
import {
  TracePageActions,
  TraceRawProvider,
} from "@/components/console/traces/TraceView";
import { traceListCrumbs } from "@/lib/console/crumbs";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { readTracePage, TracePageV2, traceQueryKey } from "./trace-v2";

export const metadata = { title: "Trace detail" };

type TraceSearchParams = TraceListSearchParams & {
  span?: string | string[];
  tab?: string | string[];
};

type ScopedTraceDetailPageProps = {
  params: Promise<{ projectId: string; traceId: string }>;
  searchParams: Promise<TraceSearchParams>;
};

type TraceAddress = { projectId: string; traceId: string; searchParams: TraceSearchParams };

/**
 * One run in full. Synchronous: the page draws its header (the crumb back to the list at once;
 * the run's title, start and actions each in a small Suspense), then the body in its own, so a
 * click shows the header before any read.
 */
export default function ScopedTraceDetailPage({
  params,
  searchParams,
}: ScopedTraceDetailPageProps) {
  const address = Promise.all([params, searchParams]).then(
    ([{ projectId, traceId }, query]): TraceAddress => ({
      projectId,
      traceId,
      searchParams: query,
    }),
  );
  return (
    <Page>
      <TraceRawProvider>
        <ConsoleHeader
          crumbs={traceListCrumbs()}
          title={
            <Suspense fallback={<TextPlaceholder className="w-64" />}>
              {address.then((trace) => (
                <TraceTitle {...trace} />
              ))}
            </Suspense>
          }
          description={
            <Suspense
              fallback={
                <>
                  Started <TextPlaceholder className="w-40" />
                </>
              }
            >
              {address.then((trace) => (
                <TraceStarted {...trace} />
              ))}
            </Suspense>
          }
          actions={
            <Suspense
              fallback={
                <>
                  <Skeleton className="size-7" />
                  <Skeleton className="h-7 w-20" />
                </>
              }
            >
              {address.then((trace) => (
                <TraceActions {...trace} />
              ))}
            </Suspense>
          }
        />
        <Suspense fallback={<TraceSkeleton />}>
          {address.then((trace) => (
            <TracePageV2 {...trace} />
          ))}
        </Suspense>
      </TraceRawProvider>
    </Page>
  );
}

function readTrace({ projectId, traceId, searchParams }: TraceAddress) {
  return readTracePage(projectId, traceId, traceQueryKey(searchParams));
}

async function TraceTitle(trace: TraceAddress) {
  const read = await readTrace(trace);
  return read ? read.props.title : "Trace";
}

async function TraceStarted(trace: TraceAddress) {
  const read = await readTrace(trace);
  return read ? traceDescription(read.props.startedAt, read.props.service) : null;
}

async function TraceActions(trace: TraceAddress) {
  const read = await readTrace(trace);
  return read ? (
    <TracePageActions
      projectId={read.projectId}
      traceId={read.props.traceId}
      compareHref={read.props.compareHref}
    />
  ) : null;
}
