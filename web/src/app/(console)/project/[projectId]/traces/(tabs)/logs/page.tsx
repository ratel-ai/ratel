import { Suspense } from "react";
import { ListSkeleton } from "@/components/console/traces/TracesSkeletons";
import type { EventListSearchParams } from "@/lib/synthesis/traces/events-view";
import { LogsPageV2 } from "./logs-v2";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Logs" };

export default async function ScopedTraceLogsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<EventListSearchParams>;
}) {
  const { projectId } = await params;
  // See ../page.tsx: a Suspense boundary, not a loading file, so filters don't flash a skeleton.
  return (
    <Suspense fallback={<ListSkeleton tab="logs" />}>
      <LogsPageV2 projectId={projectId} searchParams={await searchParams} />
    </Suspense>
  );
}
