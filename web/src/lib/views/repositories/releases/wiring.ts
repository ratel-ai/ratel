import { eq } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { repositoriesEnabledForProject } from "../gate";
import { projectRepositories } from "../schema";
import type { ReleaseServiceDeps } from "./service";
import { listReleases } from "./store";

/** The deployment's release deps: the flag, a linked repository, and the summaries read. */
export function releaseServiceDeps(): ReleaseServiceDeps {
  return {
    enabled: (projectId) => repositoriesEnabledForProject(projectId),
    hasLinkedRepository: async (projectId) => {
      const [row] = await getDb()
        .select({ id: projectRepositories.repositoryId })
        .from(projectRepositories)
        .where(eq(projectRepositories.projectId, projectId))
        .limit(1);
      return row !== undefined;
    },
    listReleases: (projectId) => listReleases(projectId),
  };
}
