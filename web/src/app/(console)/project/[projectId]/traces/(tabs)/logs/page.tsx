import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ListSkeleton } from "@/components/console/traces/TracesSkeletons";
import type { EventListSearchParams } from "@/lib/synthesis/traces/events-view";
import { searchFromParams } from "@/lib/synthesis/traces/v2/filters";
import { legacyWindowSearch } from "@/lib/synthesis/traces/v2/time-range";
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
  const query = await searchParams;
  // RTL-25: an old link's `?window=` (the Sessions, Spans and Logs timeframe) reads as the same range.
  const moved = legacyWindowSearch(searchFromParams(query));
  if (moved !== null) redirect(`/project/${encodeURIComponent(projectId)}/traces/logs${moved}`);
  return <LogsPageV2 projectId={projectId} searchParams={query} />;
}
