import { permanentRedirect } from "next/navigation";
import { operationsAsSpansSearch } from "@/lib/synthesis/traces/v2/filters";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** Operations is Spans grouped ("Group by"); an old link keeps its filters and grouping. */
export default async function OperationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<TraceListSearchParams>;
}) {
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  permanentRedirect(
    `/project/${encodeURIComponent(projectId)}/traces/spans${operationsAsSpansSearch(query)}`,
  );
}
