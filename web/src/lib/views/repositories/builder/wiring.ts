import { and, eq } from "drizzle-orm";
import { getConfig } from "@/config";
import { composition } from "@/lib/composition/ports";
import type { SandboxBuilderPort } from "@/lib/contracts/sandbox-builder";
import { REPOSITORY_SANDBOX_BUILD_JOB } from "@/lib/jobs/kinds";
import { enqueueJob } from "@/lib/jobs/queries";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { recordModelCall } from "@/lib/platform/model-call";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { publicBaseUrl } from "@/lib/platform/public-url";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { usageLimits } from "@/lib/platform/usage-limits";
import { createDrizzleRunStore } from "@/lib/views/sandboxes/adapters/drizzle-run-store";
import {
  sandboxProvider,
  sandboxProviderConfigured,
} from "@/lib/views/sandboxes/adapters/provider-from-env";
import { versionSourceEnabled } from "@/lib/views/sandboxes/gate";
import { pushVersionInProcess } from "@/lib/views/sandboxes/push-api";
import { pushPipelineDeps } from "@/lib/views/sandboxes/push-api-deps";
import { runDeps } from "@/lib/views/sandboxes/run-deps";
import { startRun } from "@/lib/views/sandboxes/runs";
import { sandboxVersions } from "@/lib/views/sandboxes/schema";
import { slackWorkspace } from "@/lib/views/slack/workspace";
import { createDrizzleDailySpend } from "../budget/daily-spend";
import { codeAgents } from "../code-agents/schema";
import { configuredGitHubApp } from "../github/app";
import { ratelCloudServicesFor } from "../ratel-cloud/wiring";
import { sourceDrainDeps } from "../source-build/wiring";
import { listRepositoryLinks } from "../store";
import type { CommitEvent } from "../webhook";
import {
  agentKeyOf,
  buildAgentOf,
  buildKeys,
  buildVersions,
  commitVersionWriter,
  createDrizzleBuildStore,
  simulatedAgentsOf,
  spanTraceSource,
  toolCallNames,
  toolNotesWriter,
} from "./adapters/drizzle";
import { BUILD_FEATURE } from "./build";
import type { BuildDrainDeps, BuildJobDeps, ReplayRunner } from "./build-ports";
import type { NotifyDeps } from "./notify";
import type { NotifyOptionsDeps } from "./notify-options";
import {
  type RebuildDeps,
  type RebuildLink,
  type RebuildOutcome,
  rebuildOnChange,
} from "./rebuild";
import { type RequestBuildDeps, requestBuild } from "./service";

/**
 * Whether the project builds simulated sandboxes: it has a builder ({@link sandboxBuilderFor})
 * and the deployment has a sandbox provider to run their versions. False in the open-source
 * edition, unless the project uses Ratel Cloud's builder: then the console offers only the image
 * path, and a simulated build is refused with `builder_unavailable`.
 */
export async function sandboxBuilderAvailable(projectId: string): Promise<boolean> {
  return sandboxProviderConfigured() && (await sandboxBuilderFor(projectId)) !== null;
}

/**
 * What the console offers for a simulated sandbox of the project: `builder` (it builds them),
 * `consent` (an open-source install with a Ratel Cloud key, where the project has not turned Ratel
 * Cloud on: the button `Turn on Ratel Cloud for this project`), or `none` (only `Your image`).
 */
export async function simulatedOffer(projectId: string): Promise<"builder" | "consent" | "none"> {
  if (!sandboxProviderConfigured()) return "none";
  if (composition.sandboxBuilder) return "builder";
  const cloud = await ratelCloudServicesFor(projectId);
  if (cloud.builder) return "builder";
  return cloud.state === "consent" ? "consent" : "none";
}

/**
 * The builder of the project's builds: the edition's, else Ratel Cloud's for a project of an
 * open-source install that turned it on (`ratel-cloud/services.ts`), else null.
 */
export async function sandboxBuilderFor(projectId: string): Promise<SandboxBuilderPort | null> {
  return composition.sandboxBuilder ?? (await ratelCloudServicesFor(projectId)).builder;
}

function queue(projectId: string, buildId: string): Promise<void> {
  return enqueueJob({ projectId, kind: REPOSITORY_SANDBOX_BUILD_JOB, payload: { buildId } }).then(
    () => undefined,
  );
}

export function requestBuildDeps(): RequestBuildDeps {
  const db = getDb();
  return {
    builds: createDrizzleBuildStore(db),
    agentKeyOf: agentKeyOf(db),
    traces: spanTraceSource(),
    queue,
    versionSource: (projectId) => versionSourceEnabled(projectId),
  };
}

export async function buildJobDeps(projectId: string): Promise<BuildJobDeps> {
  const db = getDb();
  const app = configuredGitHubApp();
  return {
    builds: createDrizzleBuildStore(db),
    agent: buildAgentOf(db),
    async tarball(projectId, repositoryId, sha) {
      const link = (await listRepositoryLinks(projectId)).find(
        (l) => l.repositoryId === repositoryId,
      );
      if (!app || !link?.installationId) throw new Error("The repository is not linked.");
      return app.downloadTarball(
        { installationId: link.installationId, fullName: link.fullName },
        sha,
      );
    },
    traces: spanTraceSource(),
    builder: await sandboxBuilderFor(projectId),
    vms: sandboxProvider(),
    pushVersion: (id, version) => pushVersionInProcess(id, version, pushPipelineDeps()),
    keys: buildKeys(db),
    versions: buildVersions(db),
    limits: usageLimits(),
    spend: createDrizzleDailySpend(db, "repo_builder"),
    organizationOf: async (projectId) => (await getOrganizationByProjectId(projectId))?.id ?? null,
    callbackUrl: () => getConfig().sandboxes.callbackUrl ?? publicBaseUrl(),
    recordSpend: (subject, usd, durationMs) =>
      recordModelCall({
        provider: "edition",
        model: "sandbox-builder",
        feature: BUILD_FEATURE,
        payer: "ratel",
        ...subject,
        outcome: "ok",
        durationMs,
        costUsd: usd,
      }),
    now: () => new Date(),
  };
}

export function buildDrainDeps(): BuildDrainDeps {
  const db = getDb();
  return {
    sourceBuilds: sourceDrainDeps(),
    builds: createDrizzleBuildStore(db),
    agentKeyOf: agentKeyOf(db),
    traces: spanTraceSource(),
    versions: buildVersions(db),
    replay: replayRunner(),
    organizationOf: async (projectId) => (await getOrganizationByProjectId(projectId))?.id ?? null,
    queue,
    saveToolNotes: toolNotesWriter(db),
    recordVersion: commitVersionWriter(db),
    observeReady: async (build) =>
      trackServerEvent(
        "feature.repositories.sandbox_built",
        { projectId: build.projectId },
        {
          object_action: "sandbox_built",
          trigger: build.trigger,
          spend_usd: build.spendUsd,
          faithfulness: build.faithfulness,
        },
      ),
    now: () => new Date(),
  };
}

/** The replay on real sandbox runs: each case is one run of the version, all tools simulated. */
export function replayRunner(deps = runDeps()): ReplayRunner {
  const runs = createDrizzleRunStore(getDb());
  return {
    async start(subject, versionId, input) {
      const started = await startRun(
        versionId,
        input,
        { ...subject, requestedBy: "builder:replay" },
        deps,
      );
      return started.ok ? started.run.id : null;
    },
    async result(projectId, runId) {
      const run = await runs.get(projectId, runId);
      if (!run || run.status === "queued" || run.status === "running") return "running";
      return run.status === "completed" ? toolCallNames(run.response) : null;
    },
  };
}

/** The rebuild of the webhook: the simulated code agents, GitHub's comparison and `requestBuild`. */
export function rebuildDeps(): RebuildDeps {
  const db = getDb();
  return {
    available: sandboxBuilderAvailable,
    simulatedAgents: simulatedAgentsOf(db),
    async compare(link, base, head) {
      const app = configuredGitHubApp();
      if (!app || !link.installationId) return [];
      const comparison = await app.compareCommits(
        { installationId: link.installationId, fullName: link.fullName },
        base,
        head,
      );
      return comparison.files;
    },
    request: (input) => requestBuild(input, requestBuildDeps()),
  };
}

/** Starts the builds a pushed or proposed change needs, for one linked project. */
export function rebuild(link: RebuildLink, event: CommitEvent): Promise<RebuildOutcome> {
  return rebuildOnChange(link, event, rebuildDeps());
}

const notifyLogger = getLogger("repositories/builder-notify");

/** The email of a Ratel user, through the edition's session port; null without one. */
async function memberEmail(organizationId: string, userId: string): Promise<string | null> {
  return (await composition.session.memberEmail?.(organizationId, userId)) ?? null;
}

async function organizationOf(projectId: string): Promise<string | null> {
  return (await getOrganizationByProjectId(projectId))?.id ?? null;
}

/** The end message of a build: the stored rows, the session port's emails and the real Slack. */
export function buildNotifyDeps(): NotifyDeps {
  const db = getDb();
  return {
    builds: createDrizzleBuildStore(db),
    async agentName(projectId, codeAgentId) {
      const [row] = await db
        .select({ name: codeAgents.name })
        .from(codeAgents)
        .where(and(eq(codeAgents.id, codeAgentId), eq(codeAgents.projectId, projectId)));
      return row?.name ?? null;
    },
    organizationOf,
    emailOf: memberEmail,
    async sandboxName(projectId, versionId) {
      const [row] = await db
        .select({ config: sandboxVersions.config })
        .from(sandboxVersions)
        .where(and(eq(sandboxVersions.id, versionId), eq(sandboxVersions.projectId, projectId)));
      return row?.config.name ?? null;
    },
    origin: () => publicBaseUrl(),
    slack: slackWorkspace(),
    log: (fields, message) => notifyLogger.warn(fields, message),
    now: () => new Date(),
  };
}

export function notifyOptionsDeps(): NotifyOptionsDeps {
  return { organizationOf, emailOf: memberEmail, slack: slackWorkspace() };
}
