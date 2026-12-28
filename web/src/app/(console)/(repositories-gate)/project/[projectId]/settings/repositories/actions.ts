"use server";

import { revalidatePath } from "next/cache";
import { revalidateProjectPages } from "@/lib/console/revalidate";
import { findProjectScope, type ProjectScope } from "@/lib/console/scope/project-scope";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { SUPPORT_SESSION_RESTRICTED_MESSAGE } from "@/lib/platform/support-session-policy";
import { type ServerEventName, trackServerEvent } from "@/lib/platform/telemetry";
import {
  BUILDER_UNAVAILABLE_MESSAGE,
  type BuildNotify,
  buildNotifyOf,
  type CodeAgentPatch,
  channelListed,
  codeAgentPatchSchema,
  connectOfferedInstallation,
  disconnectInstallation,
  finishedSetup,
  type ImageSource,
  type LinkedRepository,
  linkProjectRepository,
  loadSetupStatus,
  type McpServerLinkChoice,
  mcpServerLinkChoiceSchema,
  type NotifyChoice,
  openSetupPullRequest,
  provisionCiKey,
  type RatelCloudSimulatedSetting,
  type RepositorySetupDeps,
  redetectRepository,
  repositoryConnectionDeps,
  repositoryLinkDeps,
  repositorySetupDeps,
  type SandboxPath,
  type SetupRefusal,
  setImageSource,
  setMcpServerLink,
  setRatelCloudSimulatedFor,
  setSandboxBuildNotify,
  setSandboxPath,
  slackNotifyOptions,
  startSandboxBuild,
  startSourceBuildFor,
  unlinkProjectRepository,
  updateCodeAgent,
} from "@/lib/views/repositories";

export type RepositoryActionResult =
  | { ok: true; repository?: LinkedRepository }
  | { ok: false; error: string; code?: "builder_unavailable" };

const NOT_FOUND = { ok: false, error: "This project was not found." } as const;
const NOT_A_CHANNEL = "Choose a Slack channel from the list.";
/** Linking lets Ratel read a repository's code: an organization admin's decision (MCP: the same). */
const ADMIN_ONLY = {
  ok: false,
  error:
    "Only an organization admin links or unlinks a repository. Ask an admin of this organization.",
} as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Links a repository of an installation granted to the project (MCP: `repository_link`). */
export async function linkRepositoryAction(
  projectId: string,
  repositoryId: number,
): Promise<RepositoryActionResult> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  if (scope.role !== "admin") return ADMIN_ONLY;
  const result = await linkProjectRepository(
    { projectId: scope.project.id, repositoryId, linkedBy: scope.user.id },
    repositoryLinkDeps(),
  );
  if (!result.ok) {
    return {
      ok: false,
      error:
        result.reason === "not_configured"
          ? "The GitHub App is not set up on this install. An admin creates it in Settings > Repositories."
          : "This repository is not in an installation of this project. Install the App on it first.",
    };
  }
  await trackServerEvent(
    "feature.repositories.linked",
    {
      externalId: scope.user.externalId,
      orgId: scope.organization.id,
      projectId: scope.project.id,
    },
    { repository_id: repositoryId, created: result.created, surface: "console" },
  );
  revalidatePath(`${projectSettingsRoot(scope.project.id)}/repositories`);
  return { ok: true, repository: result.repository };
}

/** Unlinks a repository; its commits stay (MCP: `repository_unlink`). */
export async function unlinkRepositoryAction(
  projectId: string,
  repositoryId: number,
): Promise<RepositoryActionResult> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  if (scope.role !== "admin") return ADMIN_ONLY;
  const removed = await unlinkProjectRepository(
    { projectId: scope.project.id, repositoryId },
    repositoryLinkDeps(),
  );
  if (!removed) return { ok: false, error: "This project does not link that repository." };
  await trackServerEvent(
    "feature.repositories.unlinked",
    {
      externalId: scope.user.externalId,
      orgId: scope.organization.id,
      projectId: scope.project.id,
    },
    { repository_id: repositoryId, surface: "console" },
  );
  revalidatePath(`${projectSettingsRoot(scope.project.id)}/repositories`);
  return { ok: true };
}

/**
 * Connects one of the installations GitHub listed for the reader (`Use an existing installation`)
 * to the organization: each project of it then sees the installation. A browser only: the offer
 * comes from the reader's own GitHub authorization, which an MCP client cannot give.
 */
export async function connectInstallationAction(
  projectId: string,
  offerId: string,
  installationId: number,
): Promise<RepositoryActionResult & { account?: string }> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  const result = await connectOfferedInstallation(
    { offerId, installationId, userId: scope.user.id, projectId: scope.project.id },
    repositoryConnectionDeps(async (userId, id) =>
      userId === scope.user.id && id === scope.project.id ? scope.organization.id : null,
    ),
  );
  if (!result.ok) {
    return {
      ok: false,
      error:
        result.reason === "not_offered"
          ? "GitHub did not list this installation for you. Use an existing installation again."
          : "This list expired. Use an existing installation again.",
    };
  }
  await trackServerEvent(
    "feature.repositories.installation_connected",
    {
      externalId: scope.user.externalId,
      orgId: scope.organization.id,
      projectId: scope.project.id,
    },
    { installation_id: result.installationId, surface: "console" },
  );
  revalidatePath(`${projectSettingsRoot(scope.project.id)}/repositories`);
  return { ok: true, account: result.account };
}

/**
 * Takes an installation away from the organization; refused while a project of it links a
 * repository through it (MCP: `repository_disconnect_installation`). An admin's decision.
 */
export async function disconnectInstallationAction(
  projectId: string,
  installationId: number,
): Promise<RepositoryActionResult> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  if (scope.role !== "admin") {
    return {
      ok: false,
      error: "Only an organization admin disconnects a GitHub installation. Ask an admin.",
    };
  }
  const result = await disconnectInstallation(
    { organizationId: scope.organization.id, installationId },
    repositoryConnectionDeps(),
  );
  if (!result.ok) {
    return {
      ok: false,
      error:
        result.reason === "linked"
          ? `These projects link repositories through it: ${result.projects.join(", ")}. Unlink them first.`
          : "This installation is not connected to the organization.",
    };
  }
  await trackServerEvent(
    "feature.repositories.installation_disconnected",
    {
      externalId: scope.user.externalId,
      orgId: scope.organization.id,
      projectId: scope.project.id,
    },
    { installation_id: installationId, surface: "console" },
  );
  revalidatePath(`${projectSettingsRoot(scope.project.id)}/repositories`);
  return { ok: true };
}

/**
 * Corrects a code agent; each field given is kept as the customer's, and `agentKey` sets a manual
 * link (MCP: `code_agent_update`).
 */
export async function updateCodeAgentAction(
  projectId: string,
  codeAgentId: string,
  changes: CodeAgentPatch,
): Promise<RepositoryActionResult> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  const parsed = codeAgentPatchSchema.safeParse(changes);
  if (!parsed.success) return { ok: false, error: "Some of these values are not valid." };
  const result = await updateCodeAgent(scope.project.id, codeAgentId, parsed.data);
  if (!result) return { ok: false, error: "This code agent was not found." };
  await trackServerEvent(
    "feature.repositories.code_agent_corrected",
    {
      externalId: scope.user.externalId,
      orgId: scope.organization.id,
      projectId: scope.project.id,
    },
    { code_agent_id: codeAgentId, fields: result.changed, surface: "console" },
  );
  revalidatePath(`${projectSettingsRoot(scope.project.id)}/repositories`);
  return { ok: true };
}

/**
 * Sets the link of an MCP server of the code: a server key of the traces, no link, or Ratel's own
 * decision again (MCP: `code_mcp_server_update`).
 */
export async function setMcpServerLinkAction(
  projectId: string,
  serverId: string,
  choice: McpServerLinkChoice,
): Promise<RepositoryActionResult> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  const parsed = mcpServerLinkChoiceSchema.safeParse(choice);
  if (!parsed.success) return { ok: false, error: "Choose a server from the list." };
  const result = await setMcpServerLink(scope.project.id, serverId, parsed.data);
  if (!result.ok) {
    return {
      ok: false,
      error:
        result.reason === "key_taken"
          ? `This server is linked by hand to ${result.by}. Change that link first.`
          : result.reason === "unknown_key"
            ? "Choose a server from the list."
            : "This MCP server was not found.",
    };
  }
  await trackServerEvent(
    "feature.repositories.mcp_server_link_changed",
    {
      externalId: scope.user.externalId,
      orgId: scope.organization.id,
      projectId: scope.project.id,
    },
    { server_id: serverId, link: parsed.data.link, surface: "console" },
  );
  revalidatePath(`${projectSettingsRoot(scope.project.id)}/repositories`);
  return { ok: true };
}

/** Queues a new detection of a linked repository's code agents (MCP: `code_agent_redetect`). */
export async function redetectCodeAgentsAction(
  projectId: string,
  repositoryId: number,
): Promise<RepositoryActionResult> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  const queued = await redetectRepository(scope.project.id, repositoryId);
  if (!queued) return { ok: false, error: "This project does not link that repository." };
  await trackServerEvent(
    "feature.repositories.code_agents_redetected",
    {
      externalId: scope.user.externalId,
      orgId: scope.organization.id,
      projectId: scope.project.id,
    },
    { repository_id: repositoryId, surface: "console" },
  );
  // The page shows the queued detection.
  revalidatePath(`${projectSettingsRoot(scope.project.id)}/repositories`);
  return { ok: true };
}

/**
 * `Build again`: a new build of a simulated code agent's sandbox, with an optional Slack message
 * at its end: a DM to the reader or a channel (MCP: `sandbox_build_start`).
 */
export async function buildAgainAction(
  projectId: string,
  codeAgentId: string,
  notify: NotifyChoice = null,
): Promise<RepositoryActionResult & { buildId?: string }> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  const chosen = await checkedNotify(scope, notify);
  if (!chosen.ok) return chosen;
  const started = await startSandboxBuild(scope.project.id, codeAgentId, {
    notify: chosen.notify,
    by: scope.user.externalId,
  });
  if (!started.ok && started.reason === "builder_unavailable") {
    return { ok: false, error: BUILDER_UNAVAILABLE_MESSAGE, code: "builder_unavailable" };
  }
  if (!started.ok) return { ok: false, error: "This code agent is not on the simulated path." };
  const { build } = started;
  await trackServerEvent(
    "feature.repositories.sandbox_build_started",
    {
      externalId: scope.user.externalId,
      orgId: scope.organization.id,
      projectId: scope.project.id,
    },
    { code_agent_id: codeAgentId, state: build.state, surface: "console" },
  );
  revalidatePath(`${projectSettingsRoot(scope.project.id)}/repositories`);
  return { ok: true, buildId: build.id };
}

/**
 * Chooses who gets the Slack message at the end of a build: a DM to the reader, a channel, or
 * nobody (MCP: `sandbox_build_set_notify`).
 */
export async function setBuildNotifyAction(
  projectId: string,
  buildId: string,
  notify: NotifyChoice,
): Promise<RepositoryActionResult> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  const chosen = await checkedNotify(scope, notify);
  if (!chosen.ok) return chosen;
  const set =
    UUID.test(buildId) &&
    (await setSandboxBuildNotify(scope.project.id, buildId, chosen.notify, scope.user.externalId));
  if (!set) {
    return {
      ok: false,
      error: "This build was not found, its message was sent, or a teammate chose a DM for it.",
    };
  }
  await trackServerEvent(
    "feature.repositories.sandbox_build_notify_set",
    {
      externalId: scope.user.externalId,
      orgId: scope.organization.id,
      projectId: scope.project.id,
    },
    { build_id: buildId, kind: chosen.notify?.kind ?? "none", surface: "console" },
  );
  // The build page's notify card shows the choice.
  revalidatePath(`/project/${scope.project.id}/sandbox-builds/${buildId}`);
  return { ok: true };
}

/**
 * The wizard's `Build the sandbox`: puts the code agent on the simulated path, then asks for its
 * build with the Slack choice. A build that still waits (the one the path change queued) is reused
 * and takes the choice, so the build page opens it (MCP: `repository_set_sandbox_path`, then
 * `sandbox_build_start`).
 */
export async function createSimulatedAgentAction(
  projectId: string,
  codeAgentId: string,
  notify: NotifyChoice = null,
): Promise<{ ok: true; buildId: string } | { ok: false; error: string }> {
  const path = await setSandboxPathAction(projectId, codeAgentId, "simulated");
  if (!path.ok) return path;
  return buildAgainAction(projectId, codeAgentId, notify).then((result) =>
    result.ok && result.buildId
      ? { ok: true as const, buildId: result.buildId }
      : {
          ok: false as const,
          error: result.ok ? "The build did not start. Try again." : result.error,
        },
  );
}

/**
 * The `notify` of a reader's choice: a DM is theirs, and a channel is one that the app lists for
 * the organization, so nobody makes Ratel post into a channel of their choice.
 */
async function checkedNotify(
  scope: ProjectScope,
  choice: NotifyChoice,
): Promise<{ ok: true; notify: BuildNotify | null } | { ok: false; error: string }> {
  const chosen = buildNotifyOf(choice, scope.user.externalId);
  if (!chosen.ok) return { ok: false, error: NOT_A_CHANNEL };
  if (choice?.kind === "channel") {
    const { channels } = await slackNotifyOptions(scope.project.id, scope.user.externalId);
    if (!channelListed(choice, channels)) return { ok: false, error: NOT_A_CHANNEL };
  }
  return chosen;
}

/** The reader's scope when they may change the project's links, else why not. */
async function writableScope(
  projectId: string,
): Promise<ProjectScope | { ok: false; error: string }> {
  const scope = await findProjectScope(projectId);
  if (!scope) return NOT_FOUND;
  if (await isRestrictedBySupportSession()) {
    return { ok: false, error: SUPPORT_SESSION_RESTRICTED_MESSAGE };
  }
  return scope;
}

export type SetupActionResult =
  | {
      ok: true;
      pullRequestUrl?: string;
      keyPrefix?: string;
      rotated?: boolean;
      buildQueued?: boolean;
    }
  | { ok: false; error: string; code?: SetupRefusal };

/**
 * Turns `Use Ratel Cloud for simulated sandboxes` on or off for the project, and records who
 * turned it on (MCP: `set_ratel_cloud_simulated`). Needs a project admin, and the Ratel Cloud key
 * on the server to turn it on.
 */
export async function setRatelCloudSimulatedAction(
  projectId: string,
  on: boolean,
): Promise<{ ok: true; setting: RatelCloudSimulatedSetting } | { ok: false; error: string }> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  if (scope.role !== "admin") return { ok: false, error: SETUP_REFUSALS.not_admin };
  const result = await setRatelCloudSimulatedFor({
    projectId: scope.project.id,
    on: on === true,
    by: scope.user.email ?? scope.user.name ?? scope.user.externalId,
  });
  if (!result.ok) return { ok: false, error: result.message };
  await trackServerEvent(
    "feature.repositories.ratel_cloud_simulated_set",
    {
      externalId: scope.user.externalId,
      orgId: scope.organization.id,
      projectId: scope.project.id,
    },
    { on: result.setting.on, surface: "console" },
  );
  revalidateProjectPages();
  return { ok: true, setting: result.setting };
}

/** Sets how a code agent's sandbox runs: `image` or `simulated` (MCP: `repository_set_sandbox_path`). */
export async function setSandboxPathAction(
  projectId: string,
  codeAgentId: string,
  path: SandboxPath,
): Promise<SetupActionResult> {
  return setupWrite(projectId, "feature.repositories.sandbox_path_set", async (scope, deps) => {
    const result = await setSandboxPath(
      { projectId: scope.project.id, codeAgentId, path, userId: scope.user.id },
      deps,
    );
    if (!result.ok) return result;
    return {
      ok: true,
      buildQueued: result.buildQueued,
      fields: { code_agent_id: codeAgentId, path, build_queued: result.buildQueued },
    };
  });
}

/**
 * Sets where the image of a code agent comes from: `ratel_build` (`Build on Ratel`, which also
 * starts the first build) or `ci` (`Build in your CI`) (MCP: `repository_set_image_source`).
 */
export async function setImageSourceAction(
  projectId: string,
  codeAgentId: string,
  source: ImageSource,
): Promise<SetupActionResult & { buildId?: string | null }> {
  return setupWrite(projectId, "feature.repositories.image_source_set", async (scope, deps) => {
    const result = await setImageSource(
      { projectId: scope.project.id, codeAgentId, source, userId: scope.user.id },
      deps,
    );
    if (!result.ok) return result;
    return {
      ok: true,
      buildId: result.buildId,
      fields: { code_agent_id: codeAgentId, image_source: source, build_started: !!result.buildId },
    };
  });
}

/**
 * Starts the source build of a `Build on Ratel` agent at the head of its default branch, or gives
 * the build of that commit (MCP: `repository_start_source_build`).
 */
export async function startSourceBuildAction(
  projectId: string,
  codeAgentId: string,
): Promise<SetupActionResult & { buildId?: string | null }> {
  return setupWrite(projectId, "feature.repositories.source_build_started", async (scope, deps) => {
    const result = await startSourceBuildFor(
      { projectId: scope.project.id, codeAgentId, userId: scope.user.id },
      deps,
    );
    if (!result.ok) return result;
    return { ok: true, buildId: result.buildId, fields: { code_agent_id: codeAgentId } };
  });
}

/**
 * Creates the CI key of a repository and sets it as its Actions secret `RATEL_API_KEY`; a second
 * call rotates it (MCP: `repository_provision_ci_key`). The key is never shown.
 */
export async function provisionCiKeyAction(
  projectId: string,
  repositoryId: number,
): Promise<SetupActionResult> {
  return setupWrite(projectId, "feature.repositories.ci_key_provisioned", async (scope, deps) => {
    const result = await provisionCiKey(
      { projectId: scope.project.id, repositoryId, userId: scope.user.id },
      deps,
    );
    if (!result.ok) return result;
    return {
      ok: true,
      keyPrefix: result.keyPrefix,
      rotated: result.rotated,
      fields: { repository_id: repositoryId, rotated: result.rotated },
    };
  });
}

/** Opens the pull request that adds `.github/workflows/ratel.yml` (MCP: `repository_open_setup_pr`). */
export async function openSetupPullRequestAction(
  projectId: string,
  repositoryId: number,
): Promise<SetupActionResult> {
  return setupWrite(projectId, "feature.repositories.setup_pr_opened", async (scope, deps) => {
    const result = await openSetupPullRequest(
      { projectId: scope.project.id, repositoryId, userId: scope.user.id },
      deps,
    );
    if (!result.ok) return result;
    return {
      ok: true,
      pullRequestUrl: result.pullRequest.url,
      fields: { repository_id: repositoryId, reused: result.reused },
    };
  });
}

/**
 * One write of the setup: the access check, the write, its event, and
 * `feature.repositories.setup_completed` when this write finished the setup.
 */
async function setupWrite(
  projectId: string,
  event: ServerEventName,
  write: (
    scope: ProjectScope,
    deps: RepositorySetupDeps,
  ) => Promise<
    | ({ ok: true; fields: Record<string, unknown> } & Omit<
        Extract<SetupActionResult, { ok: true }>,
        "ok"
      >)
    | { ok: false; reason: SetupRefusal; message?: string }
  >,
): Promise<SetupActionResult> {
  const scope = await writableScope(projectId);
  if ("error" in scope) return scope;
  const deps = repositorySetupDeps({
    organizationId: scope.organization.id,
    role: async () => scope.role,
    restricted: () => isRestrictedBySupportSession(),
  });
  const before = await loadSetupStatus(scope.project.id);
  const result = await write(scope, deps);
  if (!result.ok) {
    return {
      ok: false,
      error: result.message ?? SETUP_REFUSALS[result.reason],
      code: result.reason,
    };
  }
  const { fields, ...shown } = result;
  const context = {
    externalId: scope.user.externalId,
    orgId: scope.organization.id,
    projectId: scope.project.id,
  };
  await trackServerEvent(event, context, { ...fields, surface: "console" });
  if (finishedSetup(before, await loadSetupStatus(scope.project.id))) {
    await trackServerEvent("feature.repositories.setup_completed", context, { surface: "console" });
  }
  revalidatePath(
    "/(console)/(repositories-gate)/project/[projectId]/settings/repositories",
    "layout",
  );
  return shown;
}

const SETUP_REFUSALS: Record<SetupRefusal, string> = {
  not_found: "This was not found in the project.",
  not_admin: "Only a project admin can do this.",
  restricted: SUPPORT_SESSION_RESTRICTED_MESSAGE,
  not_configured:
    "The GitHub App is not set up on this install. An admin creates it in Settings > Repositories.",
  not_installed: "The GitHub App is not installed on this repository. Install it first.",
  not_granted:
    "This project's GitHub grant does not hold this repository with push access. Connect GitHub again as a person who can push to it.",
  bad_request: "This request is not valid.",
  key_refused: "This project cannot have a new API key now.",
  repository_taken:
    "Another Ratel project already set up CI for this repository (its RATEL_API_KEY secret or its setup pull request). A repository has one CI setup: remove it from the other project first.",
  conflict: "Another setup changed the key at the same time. Reload the page and try again.",
  github_failed:
    "GitHub refused the change. Check that the App can write to this repository, then try again.",
  builder_unavailable: BUILDER_UNAVAILABLE_MESSAGE,
};
