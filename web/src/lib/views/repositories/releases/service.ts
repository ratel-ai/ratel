import {
  type Release,
  type ReleaseContext,
  type ReleaseRow,
  releaseContextAt,
  releaseTimeline,
} from "./timeline";

/**
 * The releases a project's pages show (RAT-2206): the Releases table of Settings > Repositories
 * and the "Started with" line of an Agent health issue. Nothing shows, and nothing is read, unless
 * `githubRepositories` is on for the project and it links a repository.
 */
export type ReleaseServiceDeps = {
  enabled(projectId: string): Promise<boolean>;
  hasLinkedRepository(projectId: string): Promise<boolean>;
  listReleases(projectId: string): Promise<ReleaseRow[]>;
};

async function shown(projectId: string, deps: ReleaseServiceDeps): Promise<boolean> {
  if (!(await deps.enabled(projectId).catch(() => false))) return false;
  return deps.hasLinkedRepository(projectId);
}

/** The project's releases, oldest first; empty when none shows. */
export async function releasesFor(projectId: string, deps: ReleaseServiceDeps): Promise<Release[]> {
  if (!(await shown(projectId, deps))) return [];
  return releaseTimeline(await deps.listReleases(projectId));
}

/** The release an issue first seen at `at` started with, or null. */
export async function releaseContextFor(
  projectId: string,
  at: string,
  deps: ReleaseServiceDeps,
): Promise<ReleaseContext | null> {
  const time = new Date(at);
  if (Number.isNaN(time.getTime())) return null;
  const releases = await releasesFor(projectId, deps);
  return releaseContextAt(projectId, releases, time.toISOString());
}
