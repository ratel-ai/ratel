import { eq } from "drizzle-orm";
import { REPOSITORY_SOURCE_BUILD_JOB } from "@/lib/jobs/kinds";
import { enqueueJob } from "@/lib/jobs/queries";
import { getDb } from "@/lib/platform/db/client";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { usageLimits } from "@/lib/platform/usage-limits";
import { bundleStore } from "@/lib/views/sandboxes/adapters/bundle-store-from-env";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import { versionSourceEnabled } from "@/lib/views/sandboxes/gate";
import { runImageBuild } from "@/lib/views/sandboxes/image-build-job";
import { imageBuildDeps } from "@/lib/views/sandboxes/register";
import { resumeWaitingChecks } from "../before-after/store";
import { createDrizzleBuildStore } from "../builder/adapters/drizzle";
import type { RebuildLink } from "../builder/rebuild";
import { rebuildDeps } from "../builder/wiring";
import { codeAgents } from "../code-agents/schema";
import { configuredGitHubApp } from "../github/app";
import { recordPushedCommit } from "../store";
import type { CommitEvent } from "../webhook";
import { ratelBuildAgents, sourceBuildReads } from "./adapters/drizzle";
import { type SourceBuildDeps, startSourceBuild } from "./build";
import type { SourceDrainDeps } from "./drain";
import { type SourceTriggerOutcome, sourceBuildOnChange } from "./triggers";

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
    versionSource: (projectId) => versionSourceEnabled(projectId),
    onEnd: async (build) => {
      const [agent] = await db
        .select({ repositoryId: codeAgents.repositoryId })
        .from(codeAgents)
        .where(eq(codeAgents.id, build.codeAgentId));
      if (!agent) return;
      await resumeWaitingChecks(
        { projectId: build.projectId, repositoryId: agent.repositoryId, sha: build.commitSha },
        db,
      );
    },
    now: () => new Date(),
  };
}

/** Starts the source builds a pushed or proposed change needs, for one linked project. */
export function sourceBuildTrigger(
  link: RebuildLink,
  event: CommitEvent,
): Promise<SourceTriggerOutcome> {
  const db = getDb();
  return sourceBuildOnChange(link, event, {
    agents: ratelBuildAgents(db),
    compare: rebuildDeps().compare,
    start: (input) => startSourceBuild(input, sourceBuildDeps()),
  });
}

/** The drain step's part of source builds. */
export function sourceDrainDeps(): SourceDrainDeps {
  return {
    builds: createDrizzleBuildStore(getDb()),
    queue: queueSourceBuild,
    now: () => new Date(),
  };
}
