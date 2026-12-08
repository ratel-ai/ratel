import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { TracePageV2 } from "./trace-v2";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Trace detail" };

export default async function ScopedTraceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; traceId: string }>;
  searchParams: Promise<
    TraceListSearchParams & { span?: string | string[]; tab?: string | string[] }
  >;
}) {
  const { projectId, traceId } = await params;
  return <TracePageV2 projectId={projectId} traceId={traceId} searchParams={await searchParams} />;
}
