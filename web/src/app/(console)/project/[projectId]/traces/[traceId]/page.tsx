import { Suspense } from "react";
import { TraceSkeleton } from "@/components/console/traces/TracesSkeletons";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { TracePageV2 } from "./trace-v2";

export const metadata = { title: "Trace detail" };

type ScopedTraceDetailPageProps = {
  params: Promise<{ projectId: string; traceId: string }>;
  searchParams: Promise<
    TraceListSearchParams & { span?: string | string[]; tab?: string | string[] }
  >;
};

/** Synchronous, so the prefetched App Shell carries the trace's skeleton and a click shows it at once. */
export default function ScopedTraceDetailPage(props: ScopedTraceDetailPageProps) {
  return (
    <Suspense
      fallback={
        <>
          <span role="status" className="sr-only">
            Loading trace…
          </span>
          <TraceSkeleton />
        </>
      }
    >
      <ScopedTraceDetailContent {...props} />
    </Suspense>
  );
}

async function ScopedTraceDetailContent({ params, searchParams }: ScopedTraceDetailPageProps) {
  const { projectId, traceId } = await params;
  return <TracePageV2 projectId={projectId} traceId={traceId} searchParams={await searchParams} />;
}
