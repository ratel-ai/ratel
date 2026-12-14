import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";
import {
  needsReleases,
  type ReleaseMark,
  withReleaseSideApplied,
} from "@/lib/synthesis/traces/v2/release-side";
import { listReleases } from "@/lib/views/repositories/releases/store";

/**
 * The Traces filter with its Before · During · After side applied (RAT-2231). Only Before and After
 * read the project's releases: the same releases the Releases table lists (its window and its
 * cap), so a release older than that is outside Before.
 */
export async function withReleaseSideFilter(
  projectId: string,
  search: string,
  filter: TraceFilter,
  load: (projectId: string) => Promise<readonly ReleaseMark[]> = listReleases,
): Promise<TraceFilter> {
  if (!needsReleases(search)) return filter;
  return withReleaseSideApplied(filter, search, await load(projectId));
}
