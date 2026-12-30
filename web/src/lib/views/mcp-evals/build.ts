import { createHash } from "node:crypto";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { BundleStore } from "@/lib/contracts/bundle-store";
import type { UsageLimitsPort } from "@/lib/contracts/usage-limits";
import { getLogger } from "@/lib/platform/logger";
import type { GitHubApp } from "../repositories/github/port";
import { sourceBuildConfig } from "../repositories/source-build/config";
import { serverSandboxName, withBuildTarget } from "../sandboxes/domain/server-image";
import { bundleKey, type SandboxVersion } from "../sandboxes/domain/version";
import type { VersionStore } from "../sandboxes/ports/version-store";
import { serverProblem } from "./domain/profile";
import { profileOf } from "./domain/settings";
import type { EvalServer, McpEvalStore } from "./store";

/**
 * The job `mcp_server_build`: the source of a server at a commit becomes a version of its image, and
 * the image build of sandboxes does the rest (`docker build` with no secret, the snapshot, the
 * limits). Ratel downloads the source: no GitHub token goes into a VM. One job takes each build of
 * the project that waits, because the queue keeps one waiting job of a kind for each project.
 */
export type ServerBuildDeps = {
  store: Pick<McpEvalStore, "askedBuilds" | "takeBuild" | "failBuild" | "get">;
  app: GitHubApp | null;
  /** The versions of the images of servers. */
  versions: Pick<VersionStore, "create" | "markUploaded">;
  bundles: BundleStore;
  limits: UsageLimitsPort;
  organizationIdOf(projectId: string): Promise<string | null>;
  /** The source builds of the organization today, those of agents and of servers. */
  builtToday(organizationId: string, now: Date): Promise<number>;
  /** Queues the image build of a version. */
  queueImage(projectId: string, versionId: string): Promise<void>;
  now(): Date;
};

const logger = getLogger("mcp-evals/build");

export async function runServerBuilds(
  projectId: string,
  deps: ServerBuildDeps,
): Promise<{ built: number; failed: number }> {
  const totals = { built: 0, failed: 0 };
  for (const { serverId, sha } of await deps.store.askedBuilds(projectId)) {
    if (!(await deps.store.takeBuild(projectId, serverId, sha))) continue;
    const problem = await buildOne(projectId, serverId, sha, deps).catch((error: unknown) => {
      const kind = error instanceof Error ? error.name : typeof error;
      logger.error(
        { project_id: projectId, server_id: serverId, error_type: kind },
        "server build broke",
      );
      return "Ratel could not read the source of the server. Build it again.";
    });
    if (problem === null) totals.built += 1;
    else {
      totals.failed += 1;
      await deps.store.failBuild(projectId, serverId, problem);
    }
  }
  return totals;
}

/** Null when the version is made and its image build waits, else why there is none. */
async function buildOne(
  projectId: string,
  serverId: string,
  sha: string,
  deps: ServerBuildDeps,
): Promise<string | null> {
  const found = await deps.store.get(projectId, serverId);
  if (!found) return "The server is gone.";
  const problem = serverProblem(found.server);
  if (problem) return `${problem.message} ${problem.next}`;
  const { repository } = found;
  if (!repository || repository.installationId === null || !deps.app) {
    return "The project does not link the repository of this server any more. Link it again.";
  }
  const organizationId = await deps.organizationIdOf(projectId);
  if (!organizationId) return "The project has no organization.";
  const config = imageConfigOf(found);
  if (!config.ok) return config.reason;

  const subject = { organizationId, projectId };
  const builds = await deps.limits.check(subject, "sandbox_org_source_builds_per_day", {
    current: await deps.builtToday(organizationId, deps.now()),
  });
  if (!builds.ok) return builds.message;
  const tarball = await deps.app.downloadTarball(
    { installationId: repository.installationId, fullName: repository.fullName },
    sha,
  );
  const bundle = {
    sha256: createHash("sha256").update(tarball).digest("hex"),
    bytes: tarball.byteLength,
  };
  const size = await deps.limits.check(subject, "sandbox_bundle_bytes", {
    current: 0,
    amount: bundle.bytes,
  });
  if (!size.ok) return size.message;
  const created = await deps.versions.create(
    {
      projectId,
      apiKeyId: null,
      config: config.config,
      image: null,
      git: { commit: sha, dirty: false },
      bundle,
      source: "ratel_build",
    },
    (current) => deps.limits.check(subject, "sandbox_versions_per_day", { current }),
  );
  if (!created.ok) return created.message;
  const { version } = created;
  const stored = await deps.bundles.put(bundleKey(version), once(tarball), bundle);
  if (!stored.ok) return "The source of the server was not stored. Build it again.";
  await deps.versions.markUploaded(projectId, version.id);
  await deps.limits.record(subject, { kind: "sandbox_version", reference: version.id });
  await deps.limits.record(subject, { kind: "sandbox_source_build", reference: version.id });
  await deps.queueImage(projectId, version.id);
  return null;
}

/** The build of the image: the Dockerfile, the stage and the context of the profile. */
export function imageConfigOf({ server, evals }: Pick<EvalServer, "server" | "evals">) {
  const { dockerfile: chosen, buildTarget, buildContext } = profileOf(server, evals?.profile);
  const dockerfile = chosen ?? server.dockerfilePath;
  if (dockerfile === null) {
    return { ok: false as const, reason: "Choose the Dockerfile of the server in its settings." };
  }
  const folder = buildContext ?? posix.dirname(dockerfile);
  const agent = {
    name: "server",
    folder: folder === "." ? "" : folder,
    dockerfilePath: dockerfile,
    configPath: null,
  };
  const made = sourceBuildConfig(agent, null);
  if (!made.ok) return made;
  const config = { ...made.config, name: serverSandboxName(server.id) };
  return { ok: true as const, config: withBuildTarget(config, buildTarget) };
}

/** The settings of the image changed after the build of this version. */
export function imageOutdated(
  version: Pick<SandboxVersion, "config">,
  found: Pick<EvalServer, "server" | "evals">,
): boolean {
  const wanted = imageConfigOf(found);
  return wanted.ok && !isDeepStrictEqual(version.config.image, wanted.config.image);
}

async function* once(body: Uint8Array) {
  yield body;
}
