import { getConfig } from "@/config";
import { SANDBOX_IMAGE_BUILD_JOB } from "@/lib/jobs/kinds";
import { enqueueJob } from "@/lib/jobs/queries";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { resolveProjectFromBearer } from "@/lib/platform/api-key-bearer";
import type { ApiKeyScope } from "@/lib/platform/api-keys/scopes";
import { getDb } from "@/lib/platform/db/client";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { getLogger } from "@/lib/platform/logger";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { usageLimits } from "@/lib/platform/usage-limits";
import { resumeWaitingChecks } from "@/lib/views/repositories/before-after/store";
import { recordPush } from "@/lib/views/repositories/push";
import { recordPushedCommit } from "@/lib/views/repositories/store";
import { bundleStore } from "./adapters/bundle-store-from-env";
import { createDrizzleVersionStore } from "./adapters/drizzle-version-store";
import { sandboxProviderConfigured } from "./adapters/provider-from-env";
import { sandboxesEnabledForProject, sandboxesOffForAll } from "./gate";
import type { PushApiDeps, PushPipelineDeps } from "./push-api";

/** What a pushed version starts: its image job, the drain after the response and its event. */
export type UploadedDeps = {
  enqueueJob: typeof enqueueJob;
  trackServerEvent: typeof trackServerEvent;
  /**
   * Drains the project's jobs after the response (`scheduleProjectDrain`, Next `after()`). Only a
   * request has a response: an in-process push (a build job) has none, and Next throws there. The
   * scheduler or the worker drains its image job.
   */
  drain?: (projectId: string) => void;
};

const logger = getLogger("repositories/push");

/** The push API over the real database, tarball store and limits. */
export function pushApiDeps(req: Request, scope: ApiKeyScope): PushApiDeps {
  return {
    ...pushPipelineDeps({ drain: (projectId) => scheduleProjectDrain(projectId) }),
    authenticate: () => resolveProjectFromBearer(req, scope),
    publicOrigin: () => getConfig().app.publicUrl || null,
    recordCommit: async (commit) => {
      await recordPush(commit, {
        enabled: (subject) => featureEnabled("githubRepositories", subject),
        recordPushedCommit: (row) => recordPushedCommit(row),
        resumeChecks: (commit) => resumeWaitingChecks(commit),
        log: (fields, message) => logger.warn(fields, message),
      });
    },
  };
}

/** The push pipeline with no request: what `pushVersionInProcess` takes. */
export function pushPipelineDeps(over: Partial<UploadedDeps> = {}): PushPipelineDeps {
  const uploaded: UploadedDeps = { enqueueJob, trackServerEvent, ...over };
  return {
    offForAll: sandboxesOffForAll,
    enabled: (projectId) => sandboxesEnabledForProject(projectId),
    organizationIdOf: async (projectId) =>
      (await getOrganizationByProjectId(projectId))?.id ?? null,
    versions: () => createDrizzleVersionStore(getDb()),
    bundles: bundleStore,
    limits: usageLimits,
    providerConfigured: () => sandboxProviderConfigured(),
    onUploaded: async ({ projectId, id, git, bundle }) => {
      await uploaded.enqueueJob({
        projectId,
        kind: SANDBOX_IMAGE_BUILD_JOB,
        payload: { versionId: id },
      });
      uploaded.drain?.(projectId);
      await uploaded.trackServerEvent(
        "sandbox_version_pushed",
        { projectId },
        {
          object_action: "sandbox_version_pushed",
          git_dirty: git?.dirty ?? null,
          bytes: bundle.bytes,
        },
      );
    },
  };
}
