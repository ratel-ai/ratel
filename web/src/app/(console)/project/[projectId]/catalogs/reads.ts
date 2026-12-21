import { notFound } from "next/navigation";
import { cache } from "react";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";

/**
 * The Catalog pages' project and organization, once per request (React `cache`): a page reads in
 * more than one Suspense (its header's data part and its body). Null without a database; not
 * found without a session or a project. The project layout already checked the reader may see the
 * project (a member of its organization).
 */
export const readCatalogScope = cache(async (projectId: string) => {
  if (!(await dbConfigured())) return null;
  const context = await getSessionContext();
  if (!context) notFound();
  const project = await getProjectById(projectId);
  if (!project) notFound();
  return { project, organization: context.organization };
});
