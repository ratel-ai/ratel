import { Suspense } from "react";
import { RunsSkeleton } from "@/components/console/traces/TracesSkeletons";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { RunsPageV2 } from "../runs-v2";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Turns" };

/**
 * Traces, Turns tab (RC-503): the second tab, after Sessions.
 */
export default async function TracesTurnsTabPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<TraceListSearchParams>;
}) {
  const { projectId } = await params;
  return (
    <Suspense fallback={<RunsSkeleton tab="turns" />}>
      <RunsPageV2 projectId={projectId} searchParams={await searchParams} />
    </Suspense>
  );
}
