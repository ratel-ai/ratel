import { Suspense } from "react";
import { RunsSkeleton } from "@/components/console/traces/TracesSkeletons";
import { SessionListPage } from "@/components/console/traces-sessions/SessionListPage";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";

export const metadata = { title: "Traces" };

type ScopedTracesPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<TraceListSearchParams & { show?: string | string[] }>;
};

/**
 * RC-503: the first tab lists sessions only, and Turns has its own tab (`./turns`).
 *
 * Synchronous, so the prefetched App Shell carries the tab's skeleton and a click shows it at
 * once. A Suspense boundary here rather than a route `loading.tsx`: Next swaps a route's loading
 * file in on every search-param change, so each filter would flash a skeleton, while this
 * boundary stays revealed and the page dims in place as the next view loads.
 */
export default function ScopedTracesPage(props: ScopedTracesPageProps) {
  return (
    <Suspense fallback={<RunsSkeleton />}>
      <ScopedTracesPageContent {...props} />
    </Suspense>
  );
}

async function ScopedTracesPageContent({ params, searchParams }: ScopedTracesPageProps) {
  const { projectId } = await params;
  return <SessionListPage projectId={projectId} searchParams={await searchParams} />;
}
