import { getProjectScope, type ProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";

/**
 * The project a Sentiment analysis or Root cause analysis page renders for, or null when the
 * page is not found: no database. The project is scoped first (`getProjectScope` turns a
 * non-member away). Not an upstream file: both pages called the same checks inline, which no
 * test could reach.
 */

/** What the decision reads; the defaults are the deployment's. */
export interface SentimentPageScopeDeps {
  dbConfigured: () => boolean;
  getProjectScope: (projectId: string) => Promise<ProjectScope>;
}

const defaults: SentimentPageScopeDeps = {
  dbConfigured: isDbConfigured,
  getProjectScope,
};

export async function sentimentPageScope(
  projectId: string,
  deps: SentimentPageScopeDeps = defaults,
): Promise<ProjectScope | null> {
  if (!deps.dbConfigured()) return null;
  return deps.getProjectScope(projectId);
}
