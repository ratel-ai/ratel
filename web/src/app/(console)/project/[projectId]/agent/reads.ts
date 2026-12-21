import { cache } from "react";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";

/**
 * The Agent pages' scope, once per request (React `cache`): a page reads it in more than one
 * Suspense (the header's description and actions, and the body). Null without a database; not
 * found for a project the reader has no access to.
 */
export const readAgentScope = cache(async (projectId: string) =>
  (await dbConfigured()) ? requireProjectScope(projectId) : null,
);
