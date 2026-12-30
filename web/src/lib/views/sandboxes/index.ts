import { getDb } from "@/lib/platform/db/client";
import { createDrizzleSecretStore } from "./adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "./adapters/drizzle-version-store";
import type { SandboxRun } from "./domain/run";
import type { SandboxVersion } from "./domain/version";
import { versionSpec } from "./page-model";
import { runDeps } from "./run-deps";
import type { ParamSpec } from "./run-form";
import * as runs from "./runs";
import { type SecretSource, secretSources } from "./secret-values";

/** The public interface of the module: other modules import only this file. */
export { newestByName, onlyByIdRefusal, runsByName } from "./domain/by-name";
export type { RatelYaml } from "./domain/config";
export type { SmokeResult } from "./domain/contract";
export type { VersionOrigin } from "./domain/origin";
export type { RunStatus, SandboxRun, ToolFixture } from "./domain/run";
export { apiStatus as sandboxRunStatus } from "./domain/run";
export { sandboxesEnabledForProject, sandboxOrganizationIds } from "./gate";
export { sandboxesHref, sandboxHref } from "./paths";
export { configReadsOf, type RunConfigReads, sandboxRunsToday } from "./run-config";
export type { StartRunOptions, StartRunResult } from "./runs";
export type { SecretSource as SandboxSecretSource } from "./secret-values";
export { olderOfOriginIds, repeatedVersionIds, versionLabel } from "./version-label";

/** A version as another module reads it. */
export type SandboxVersionSummary = Pick<
  SandboxVersion,
  "id" | "projectId" | "sandboxId" | "name" | "git" | "origin" | "onlyById" | "status" | "createdAt"
> & {
  tools: ReadonlyArray<{ name: string; sideEffect: boolean }>;
  /** The params that `ratel.yaml` declares. */
  params: ParamSpec[];
};

/**
 * A version as an agent reads it to call it: its configuration (input example, params, tools) and
 * its smoke check. It has no image reference, bundle or preparation log.
 */
export type SandboxVersionDetail = Pick<
  SandboxVersion,
  | "id"
  | "projectId"
  | "sandboxId"
  | "name"
  | "git"
  | "origin"
  | "onlyById"
  | "status"
  | "reason"
  | "config"
  | "smoke"
  | "createdAt"
>;

/** The runs that the VM of a version takes at the same time now. */
export function sandboxPlaces(projectId: string, versionId: string): Promise<number> {
  const { vms, runsPerVm } = runDeps();
  return vms.places(projectId, versionId, runsPerVm);
}

/** Starts one run of a ready version in a new container of a warm VM. It answers before the run ends. */
export function startRun(
  versionId: string,
  input: unknown,
  options: runs.StartRunOptions,
): Promise<runs.StartRunResult> {
  return runs.startRun(versionId, input, options, runDeps());
}

export function getRun(projectId: string, runId: string): Promise<SandboxRun | null> {
  return runs.getRun(projectId, runId, runDeps());
}

/** The newest first, always with the version of each sandbox that a run by name takes. */
export async function listSandboxVersions(
  projectId: string,
  limit: number,
): Promise<SandboxVersionSummary[]> {
  const versions = await createDrizzleVersionStore(getDb()).list(projectId, limit, {
    newestReadyOfEach: true,
  });
  return versions.map(summary);
}

export async function getSandboxVersion(
  projectId: string,
  versionId: string,
): Promise<SandboxVersionSummary | null> {
  const version = await createDrizzleVersionStore(getDb()).get(projectId, versionId);
  return version ? summary(version) : null;
}

/**
 * The newest first, with the configuration and the smoke check of each version. `sandboxName`: only
 * the versions of that sandbox.
 */
export async function listSandboxVersionDetails(
  projectId: string,
  limit: number,
  sandboxName?: string,
): Promise<SandboxVersionDetail[]> {
  const options = sandboxName === undefined ? {} : { sandboxName };
  const versions = await createDrizzleVersionStore(getDb()).list(projectId, limit, options);
  return versions.map(detail);
}

export async function getSandboxVersionDetail(
  projectId: string,
  versionId: string,
): Promise<SandboxVersionDetail | null> {
  const version = await createDrizzleVersionStore(getDb()).get(projectId, versionId);
  return version ? detail(version) : null;
}

/** The version of the sandbox that a run by name takes, or null (`domain/by-name.ts`). */
export async function newestReadySandboxVersion(
  projectId: string,
  name: string,
): Promise<SandboxVersionDetail | null> {
  const version = await createDrizzleVersionStore(getDb()).newestReady(projectId, name);
  return version ? detail(version) : null;
}

/** A tool that does not run live in an eval has side effects: it is simulated or recorded. */
function summary(version: SandboxVersion): SandboxVersionSummary {
  const { id, projectId, sandboxId, name, git, status, createdAt, config } = version;
  const { origin = null, onlyById = false } = version;
  const tools = Object.entries(config.tools ?? {}).map(([name, tool]) => ({
    name,
    sideEffect: (tool.mode ?? "simulated") !== "live",
  }));
  const { params } = versionSpec(config);
  return {
    ...{ id, projectId, sandboxId, name, git, origin, onlyById, status, createdAt },
    tools,
    params,
  };
}

function detail(version: SandboxVersion): SandboxVersionDetail {
  const { id, projectId, sandboxId, name, git, status, reason, config, smoke, createdAt } = version;
  const { origin = null, onlyById = false } = version;
  return {
    ...{ id, projectId, sandboxId, name, git, origin, onlyById, status, reason, createdAt },
    config,
    smoke,
  };
}

/**
 * Where the value of each name comes from for this sandbox: its own value, the project value, or
 * none. It reads names and levels only, never a value.
 */
export async function sandboxSecretSources(
  projectId: string,
  sandboxName: string,
  names: readonly string[],
): Promise<Array<{ name: string; source: SecretSource }>> {
  if (names.length === 0) return [];
  const store = createDrizzleSecretStore(getDb());
  const [atProject, atSandbox] = await Promise.all([
    store.list(projectId, null),
    store.list(projectId, sandboxName),
  ]);
  return secretSources(names, [
    ...atProject.map(({ name }) => ({ name, sandboxName: null })),
    ...atSandbox.map(({ name }) => ({ name, sandboxName })),
  ]);
}
