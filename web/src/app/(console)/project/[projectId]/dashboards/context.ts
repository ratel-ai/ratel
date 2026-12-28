import { findProjectScope, type ProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";

/** The reader's project, or null where no database is connected or the reader is not a member of its organization. */
export async function dashboardsScope(projectId: string): Promise<ProjectScope | null> {
  return (await dbConfigured()) ? findProjectScope(projectId) : null;
}
