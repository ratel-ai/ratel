import { cacheLife } from "next/cache";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { dbConfigured } from "@/lib/platform/db/request";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * `clientCache`, an experiment: a page renders from a private cache (`'use cache: private'`), so a
 * prefetch of it carries its content and the browser reuses it for `CLIENT_CACHE_LIFE.stale`
 * seconds. The server keeps nothing between requests: each request that reaches it reads the
 * session and checks access again. An action that calls `revalidatePath`, `updateTag` or
 * `revalidateTag` clears the browser's copy at once.
 */

/**
 * The life of a private cache. Next leaves a private cache out of prefetches below 30 s of `stale`,
 * and out of every prerender when it expires within 5 minutes (`cacheLife`, "Prerendering
 * behavior"). A minute bounds how long a browser shows a page after its reader lost access.
 */
export const CLIENT_CACHE_LIFE = { stale: 60, revalidate: 300, expire: 3600 } as const;

/**
 * Whether the switch is on for this subject. Read outside every cache scope: a page reads it, then
 * renders its private copy or its usual one.
 */
export function clientCacheOn(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled("clientCache", subject, deps);
}

export type ProjectAccess = "no-database" | "open" | "closed";

export type ProjectAccessDeps = {
  dbConfigured: () => Promise<boolean>;
  find: (projectId: string) => Promise<{ project: { id: string } } | null>;
};

/** The project layout's check: no database yet, a project the reader may see, or not. */
export async function projectAccess(
  projectId: string,
  deps: ProjectAccessDeps = { dbConfigured, find: findProjectScope },
): Promise<ProjectAccess> {
  if (!(await deps.dbConfigured())) return "no-database";
  return (await deps.find(projectId)) ? "open" : "closed";
}

/**
 * `projectAccess` in a private cache: it reads the session (cookies) and runs in a prefetch, so
 * the project's pages below it can be prefetched. The server keeps no copy between requests.
 */
export async function privateProjectAccess(projectId: string): Promise<ProjectAccess> {
  "use cache: private";
  cacheLife(CLIENT_CACHE_LIFE);
  return projectAccess(projectId);
}

export type RememberOnNavigationDeps = {
  /** Next's `navigation()`: what follows runs when the reader navigates, never in a prefetch. */
  navigation: () => Promise<void>;
  /** The edition's memory of the last project (`SessionPort.rememberProject`). */
  remember: ((projectId: string) => Promise<void>) | undefined;
};

/**
 * The last project is a write: it waits for the navigation, so a prefetch of a project's page
 * never moves the reader's last project.
 */
export async function rememberOnNavigation(
  projectId: string,
  deps: RememberOnNavigationDeps,
): Promise<void> {
  await deps.navigation();
  await deps.remember?.(projectId);
}
