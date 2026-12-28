import { cache } from "react";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";

/**
 * The Catalog pages' project and organization, once per request (React `cache`): a page reads in
 * more than one Suspense (its header's data part and its body). Null without a database; not
 * found for a project the reader may not see.
 */
export const readCatalogScope = cache(async (projectId: string) => {
  if (!(await dbConfigured())) return null;
  const { project, organization } = await requireProjectScope(projectId);
  return { project, organization };
});
