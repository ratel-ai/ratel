import { createHash } from "node:crypto";
import type { BundleStore } from "@/lib/contracts/bundle-store";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import type { UsageLimitsPort, UsageSubject } from "@/lib/contracts/usage-limits";
import { getLogger } from "@/lib/platform/logger";
import { buildOriginOf } from "@/lib/views/sandboxes/domain/origin";
import { bundleKey } from "@/lib/views/sandboxes/domain/version";
import { SOURCE_TOO_LONG_REASON } from "@/lib/views/sandboxes/image-build-job";
import type { VersionStore } from "@/lib/views/sandboxes/ports/version-store";
import type { BuildStore, SandboxBuild } from "../builder/build-ports";
import type { BuildReason } from "../builder/domain/state";
import type { GitHubApp, RepositoryRef } from "../github/port";
import { type SourceAgent, sourceBuildConfig } from "./config";

/**
 * `Build on Ratel` (decision build-on-ratel): Ratel builds the Dockerfile of a code agent from its
 * repository at a commit. The build is a row of `sandbox_builds` with the kind `source`. Its job
 * downloads the tarball of the commit through the GitHub App on Ratel's side, so no GitHub token
 * goes into a VM, stores it as the bundle of a new version (source `ratel_build`), and runs the
 * existing image pipeline: `docker build` in a prepare VM, the snapshot, the smoke check. Limits
 * (decision source-build-limits): 20 minutes, and a daily count per organization.
 */
export type SourceBuildDeps = {
  builds: Pick<BuildStore, "create" | "get" | "move" | "patch" | "claim">;
  /** The source build of this code agent at this commit that is not failed, or null. */
  reusable(codeAgentId: string, commitSha: string): Promise<SandboxBuild | null>;
  /**
   * Makes the build of a pull request the build of a push to this branch: the branch has the same
   * commit now, so its code is merged. The versions that Ratel built from the commit change too.
   */
  adopt(buildId: string, branch: string): Promise<SandboxBuild | null>;
  /** The source builds of the organization's projects that started on this UTC day. */
  startedToday(organizationId: string, now: Date): Promise<number>;
  agent(
    projectId: string,
    codeAgentId: string,
  ): Promise<(SourceAgent & { repositoryId: number }) | null>;
  repository(
    projectId: string,
    repositoryId: number,
  ): Promise<(RepositoryRef & { defaultBranch: string }) | null>;
  app: GitHubApp | null;
  versions: VersionStore;
  bundles: BundleStore;
  limits: UsageLimitsPort;
  organizationIdOf(projectId: string): Promise<string | null>;
  /** Records the commit and its version in `repository_commits`, with the source `ratel_build`. */
  recordCommit(input: {
    projectId: string;
    repositoryId: number;
    sha: string;
    branch: string;
    pullRequest: number | null;
    versionId: string;
  }): Promise<void>;
  /** Runs the image job `sandbox_image_build` of the version to its end (ready or failed). */
  buildImage(projectId: string, versionId: string): Promise<void>;
  /** Queues the job of a source build. */
  queue(projectId: string, buildId: string): Promise<void>;
  /**
   * Called once the build ended (ready or failed): it queues again the pull request checks that
   * wait for the image of its commit. A failure is logged.
   */
  onEnd?(build: SandboxBuild): Promise<unknown>;
  now(): Date;
};

export type StartSourceBuildInput = {
  projectId: string;
  codeAgentId: string;
  commitSha: string;
  /** What asked for it: `setup` (the wizard), `push`, `pull_request`, `manual`. */
  trigger: string;
  pullRequest?: number | null;
  /** The branch and the pull request title of the change, from its GitHub event. */
  branch?: string | null;
  pullRequestTitle?: string | null;
};

export type SourceBuildJobPayload = { buildId: string };

/** The end of the log a source build keeps. */
export const MAX_SOURCE_LOG_CHARS = 64_000;

const logger = getLogger("repositories/source-build");

/**
 * Starts the source build of a code agent at a commit, or gives the one that exists: a commit is
 * built one time while its build is not failed.
 */
export async function startSourceBuild(
  input: StartSourceBuildInput,
  deps: Pick<SourceBuildDeps, "builds" | "reusable" | "adopt" | "queue">,
): Promise<{ build: SandboxBuild; reused: boolean }> {
  const existing = await reuse(input, deps);
  if (existing) return { build: existing, reused: true };
  let build: SandboxBuild;
  try {
    build = await deps.builds.create({
      projectId: input.projectId,
      codeAgentId: input.codeAgentId,
      commitSha: input.commitSha,
      trigger: input.trigger,
      pullRequest: input.pullRequest ?? null,
      branch: input.branch ?? null,
      pullRequestTitle: input.pullRequestTitle ?? null,
      state: "queued",
      reason: null,
      kind: "source",
    });
  } catch (error) {
    // A start at the same time made the build first (`sandbox_builds_source_commit_idx`).
    const made = await reuse(input, deps);
    if (made) return { build: made, reused: true };
    throw error;
  }
  await deps.queue(input.projectId, build.id);
  return { build, reused: false };
}

/** The build of the commit. A push that moves its branch to a pull request's commit takes it over. */
async function reuse(
  input: StartSourceBuildInput,
  deps: Pick<SourceBuildDeps, "reusable" | "adopt">,
): Promise<SandboxBuild | null> {
  const found = await deps.reusable(input.codeAgentId, input.commitSha);
  const merged = input.trigger === "push" && !input.pullRequest && input.branch;
  if (!found || !merged || found.pullRequest === null) return found;
  return (await deps.adopt(found.id, input.branch as string)) ?? found;
}

/**
 * The job `repository_source_build`. A build that cannot claim (another build of its code agent
 * runs) stays queued, and the drain step queues it again.
 */
export async function runSourceBuild(
  projectId: string,
  payload: SourceBuildJobPayload,
  deps: SourceBuildDeps,
): Promise<{ status: string }> {
  if (!(await deps.builds.claim(payload.buildId, deps.now()))) return { status: "skipped" };
  const build = await deps.builds.get(payload.buildId);
  if (!build || build.projectId !== projectId) return { status: "skipped" };
  await deps.builds.patch(build.id, { phase: "image", phaseAt: deps.now() });
  try {
    return await run(build, deps);
  } finally {
    const ended = await deps.builds.get(build.id).catch(() => null);
    if (ended && deps.onEnd && (ended.state === "ready" || ended.state === "failed")) {
      await deps
        .onEnd(ended)
        .catch((error: unknown) =>
          logger.warn({ build_id: build.id, err: error }, "checks of the source build not queued"),
        );
    }
  }
}

async function run(build: SandboxBuild, deps: SourceBuildDeps): Promise<{ status: string }> {
  const { projectId } = build;
  try {
    return await withFeatureSpan(
      "repositories",
      "source_build",
      () => buildFromSource(build, deps),
      {
        attributes: { "project.id": projectId, "build.id": build.id },
      },
    );
  } catch (error) {
    const kind = error instanceof Error ? error.name : typeof error;
    logger.error(
      { project_id: projectId, build_id: build.id, error_type: kind },
      "source build broke",
    );
    await fail(build, "error", deps);
    return { status: "failed" };
  }
}

async function buildFromSource(
  build: SandboxBuild,
  deps: SourceBuildDeps,
): Promise<{ status: string }> {
  const { projectId } = build;
  const [organizationId, agent] = await Promise.all([
    deps.organizationIdOf(projectId),
    deps.agent(projectId, build.codeAgentId),
  ]);
  const repository = agent ? await deps.repository(projectId, agent.repositoryId) : null;
  if (!organizationId || !agent || !repository || !deps.app) {
    await fail(build, "not_configured", deps);
    return { status: "failed" };
  }
  const subject = { organizationId, projectId };
  const started = deps.now();
  const allowed = await deps.limits.check(subject, "sandbox_org_source_builds_per_day", {
    // This build counts in `startedToday` already.
    current: Math.max(0, (await deps.startedToday(organizationId, started)) - 1),
  });
  if (!allowed.ok) {
    await fail(build, "build_limit_reached", deps, `> ${allowed.message}\n`);
    return { status: "failed" };
  }
  try {
    return await buildVersion(build, agent, repository, subject, deps);
  } finally {
    const seconds = Math.ceil((deps.now().getTime() - started.getTime()) / 1000);
    await deps.limits
      .record(subject, { kind: "sandbox_source_build", reference: build.id, seconds })
      .catch((error: unknown) =>
        logger.warn({ build_id: build.id, err: error }, "source build usage not recorded"),
      );
  }
}

async function buildVersion(
  build: SandboxBuild,
  agent: SourceAgent & { repositoryId: number },
  repository: RepositoryRef & { defaultBranch: string },
  subject: UsageSubject,
  deps: SourceBuildDeps,
): Promise<{ status: string }> {
  const app = deps.app as GitHubApp;
  const { projectId, commitSha } = build;
  const text = agent.configPath
    ? await app.readFile(repository, commitSha, agent.configPath)
    : null;
  const configured = sourceBuildConfig(agent, text);
  if (!configured.ok) {
    await fail(build, "build_failed", deps, `> ${configured.reason}\n`);
    return { status: "failed" };
  }
  const tarball = await app.downloadTarball(repository, commitSha);
  const bundle = {
    sha256: createHash("sha256").update(tarball).digest("hex"),
    bytes: tarball.byteLength,
  };
  const size = await deps.limits.check(subject, "sandbox_bundle_bytes", {
    current: 0,
    amount: bundle.bytes,
  });
  if (!size.ok) {
    await fail(build, "build_failed", deps, `> ${size.message}\n`);
    return { status: "failed" };
  }
  // Read again: a push can have taken the build over since it started (`adopt`).
  const from = (await deps.builds.get(build.id)) ?? build;
  const created = await deps.versions.create(
    {
      projectId,
      apiKeyId: null,
      config: configured.config,
      image: null,
      git: { commit: commitSha, dirty: false },
      // What the event that started the build named, read with the rules of a push.
      origin: buildOriginOf({
        branch: from.branch ?? null,
        pullRequest: from.pullRequest,
        pullRequestTitle: from.pullRequestTitle ?? null,
      }),
      bundle,
      source: "ratel_build",
    },
    (current) => deps.limits.check(subject, "sandbox_versions_per_day", { current }),
  );
  if (!created.ok) {
    await fail(build, "build_limit_reached", deps, `> ${created.message}\n`);
    return { status: "failed" };
  }
  const { version } = created;
  await deps.limits.record(subject, { kind: "sandbox_version", reference: version.id });
  const stored = await deps.bundles.put(bundleKey(version), once(tarball), bundle);
  if (!stored.ok) throw new Error(`the source tarball was not stored (${stored.reason})`);
  await deps.versions.markUploaded(projectId, version.id);
  await deps.builds.patch(build.id, { sandboxVersionId: version.id });
  // A push can take the build over between the read above and the new version. The patch waits for
  // `adopt`, so this read sees it, and a later `adopt` sees the version.
  const now = (await deps.builds.get(build.id)) ?? from;
  if (from.pullRequest !== null && now.pullRequest === null && now.branch) {
    await deps.adopt(build.id, now.branch);
  }
  await deps
    .recordCommit({
      projectId,
      repositoryId: agent.repositoryId,
      sha: commitSha,
      branch:
        now.pullRequest === null ? repository.defaultBranch : `refs/pull/${now.pullRequest}/head`,
      pullRequest: now.pullRequest,
      versionId: version.id,
    })
    .catch((error: unknown) =>
      logger.warn({ build_id: build.id, err: error }, "source build commit not recorded"),
    );

  await deps.buildImage(projectId, version.id);
  const built = await deps.versions.get(projectId, version.id);
  const log = built?.buildLog ?? "";
  if (built?.status === "ready") {
    const moved = await deps.builds.move(
      build.id,
      ["building"],
      "ready",
      { log: tail(log) },
      deps.now(),
    );
    return { status: moved ? "ready" : "stopped" };
  }
  const reason: BuildReason = built?.reason?.startsWith(SOURCE_TOO_LONG_REASON)
    ? "timeout"
    : "build_failed";
  await fail(build, reason, deps, `${built?.reason ? `> ${built.reason}\n` : ""}${log}`);
  return { status: "failed" };
}

/** Ends a build `failed`. Its version is not ready, so the last ready version stays active. */
async function fail(
  build: SandboxBuild,
  reason: BuildReason,
  deps: Pick<SourceBuildDeps, "builds" | "now">,
  log?: string,
): Promise<void> {
  await deps.builds.move(
    build.id,
    ["building", "queued"],
    "failed",
    { reason, ...(log === undefined ? {} : { log: tail(log) }) },
    deps.now(),
  );
}

/** The end of a log, at most {@link MAX_SOURCE_LOG_CHARS}. */
function tail(log: string): string {
  if (log.length <= MAX_SOURCE_LOG_CHARS) return log;
  return `[the start of the log is cut]\n${log.slice(-MAX_SOURCE_LOG_CHARS)}`;
}

async function* once(body: Uint8Array) {
  yield body;
}
