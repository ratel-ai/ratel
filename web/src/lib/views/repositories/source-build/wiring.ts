import { REPOSITORY_SOURCE_BUILD_JOB } from "@/lib/jobs/kinds";
import { enqueueJob } from "@/lib/jobs/queries";
import { getDb } from "@/lib/platform/db/client";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { usageLimits } from "@/lib/platform/usage-limits";
import { bundleStore } from "@/lib/views/sandboxes/adapters/bundle-store-from-env";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import { runImageBuild } from "@/lib/views/sandboxes/image-build-job";
import { imageBuildDeps } from "@/lib/views/sandboxes/register";
import { createDrizzleBuildStore } from "../builder/adapters/drizzle";
import { repositoriesEnabledForProject } from "../gate";
import { configuredGitHubApp } from "../github/app";
import { recordPushedCommit } from "../store";
import { sourceBuildReads } from "./adapters/drizzle";
import type { SourceBuildDeps } from "./build";
import type { SourceDrainDeps } from "./drain";

/** Queues the job of a source build. */
export async function queueSourceBuild(projectId: string, buildId: string): Promise<void> {
  await enqueueJob({ projectId, kind: REPOSITORY_SOURCE_BUILD_JOB, payload: { buildId } });
}

/** The services of a source build on this deployment. */
export function sourceBuildDeps(): SourceBuildDeps {
  const db = getDb();
  return {
    builds: createDrizzleBuildStore(db),
    ...sourceBuildReads(db),
    app: configuredGitHubApp(),
    versions: createDrizzleVersionStore(db),
    bundles: bundleStore(),
    limits: usageLimits(),
    organizationIdOf: async (projectId) =>
      (await getOrganizationByProjectId(projectId))?.id ?? null,
    recordCommit: async ({ versionId, ...commit }) => {
      await recordPushedCommit(
        {
          ...commit,
          baseSha: null,
          title: "",
          author: null,
          sandboxVersionId: versionId,
          diff: null,
          diffTruncated: false,
          source: "ratel_build",
        },
        db,
      );
    },
    buildImage: async (projectId, versionId) => {
      await runImageBuild(projectId, { versionId }, imageBuildDeps());
    },
    queue: queueSourceBuild,
    enabled: (projectId) => repositoriesEnabledForProject(projectId),
    now: () => new Date(),
  };
}

/** The drain step's part of source builds. */
export function sourceDrainDeps(): SourceDrainDeps {
  return {
    builds: createDrizzleBuildStore(getDb()),
    queue: queueSourceBuild,
    now: () => new Date(),
  };
}
