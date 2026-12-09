import { Suspense } from "react";
import { RunsSkeleton } from "@/components/console/traces/TracesSkeletons";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { RunsPageV2 } from "../runs-v2";

export const metadata = { title: "Turns" };

type TracesTurnsTabPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<TraceListSearchParams>;
};

/**
 * Traces, Turns tab (RC-503): the second tab, after Sessions. Synchronous, so the prefetched
 * App Shell carries the tab's skeleton and a click shows it at once; see `../page.tsx` for why
 * a Suspense boundary and not a route `loading.tsx`.
 */
export default function TracesTurnsTabPage(props: TracesTurnsTabPageProps) {
  return (
    <Suspense fallback={<RunsSkeleton tab="turns" />}>
      <TracesTurnsTabPageContent {...props} />
    </Suspense>
  );
}

async function TracesTurnsTabPageContent({ params, searchParams }: TracesTurnsTabPageProps) {
  const { projectId } = await params;
  return <RunsPageV2 projectId={projectId} searchParams={await searchParams} />;
}
