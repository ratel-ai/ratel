import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ListSkeleton } from "@/components/console/traces/TracesSkeletons";
import { searchFromParams } from "@/lib/synthesis/traces/v2/filters";
import { legacyWindowSearch } from "@/lib/synthesis/traces/v2/time-range";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { SpansPageV2 } from "./spans-v2";

export const metadata = { title: "Spans" };

type SpansPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<TraceListSearchParams>;
};

/**
 * Synchronous, so the prefetched App Shell carries the tab's skeleton and a click shows it at
 * once; see `../page.tsx` for why a Suspense boundary and not a route `loading.tsx`.
 */
export default function SpansPage(props: SpansPageProps) {
  return (
    <Suspense fallback={<ListSkeleton tab="spans" />}>
      <SpansPageContent {...props} />
    </Suspense>
  );
}

async function SpansPageContent({ params, searchParams }: SpansPageProps) {
  const { projectId } = await params;
  const query = await searchParams;
  // RTL-25: an old link's `?window=` (the Sessions, Spans and Logs timeframe) reads as the same range.
  const moved = legacyWindowSearch(searchFromParams(query));
  if (moved !== null) redirect(`/project/${encodeURIComponent(projectId)}/traces/spans${moved}`);
  return <SpansPageV2 projectId={projectId} searchParams={query} />;
}
