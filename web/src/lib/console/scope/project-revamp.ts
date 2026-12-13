import { revampForOrganization } from "@/lib/console/revamp-gate";
import { requireProjectScope } from "./project-scope";

/**
 * `consoleRevamp` for the project's organization, for a page's crumbs and title (FCI-39). The
 * scope read is cached per request, so a page that reads it already pays nothing more.
 */
export async function projectRevamp(projectId: string): Promise<boolean> {
  const { organization } = await requireProjectScope(projectId);
  return revampForOrganization(organization.id);
}
