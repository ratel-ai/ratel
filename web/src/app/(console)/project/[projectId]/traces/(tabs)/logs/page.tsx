import { Suspense } from "react";
import { ListSkeleton } from "@/components/console/traces/TracesSkeletons";
import type { EventListSearchParams } from "@/lib/synthesis/traces/events-view";
import { LogsPageV2 } from "./logs-v2";

export const metadata = { title: "Logs" };

type ScopedTraceLogsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<EventListSearchParams>;
};

/**
 * Synchronous, so the prefetched App Shell carries the tab's skeleton and a click shows it at
 * once; see `../page.tsx` for why a Suspense boundary and not a route `loading.tsx`.
 */
export default function ScopedTraceLogsPage(props: ScopedTraceLogsPageProps) {
  return (
    <Suspense fallback={<ListSkeleton tab="logs" />}>
      <ScopedTraceLogsPageContent {...props} />
    </Suspense>
  );
}

async function ScopedTraceLogsPageContent({ params, searchParams }: ScopedTraceLogsPageProps) {
  const { projectId } = await params;
  return <LogsPageV2 projectId={projectId} searchParams={await searchParams} />;
}
