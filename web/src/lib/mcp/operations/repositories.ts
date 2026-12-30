import { z } from "zod";
import { composition } from "@/lib/composition/ports";
import { authOrganizationId, type McpAuthContext, membershipFor } from "@/lib/mcp/auth";
import { McpOperationError, notFound } from "@/lib/mcp/errors";
import { mcpEventContext } from "@/lib/mcp/operations/health";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { type ServerEventName, trackServerEvent } from "@/lib/platform/telemetry";
import {
  BUILDER_UNAVAILABLE_MESSAGE,
  type BuildNotify,
  buildBranchLines,
  buildNotifyOf,
  type CodeAgentList,
  type CodeAgentPatch,
  type CommitChange,
  channelListed,
  codeAgentPatchSchema,
  commitChangeDeps,
  type DisconnectResult,
  disconnectInstallation,
  finishedSetup,
  GITHUB_EVENT_TYPES,
  type GithubEventFilter,
  type GithubEventView,
  IMAGE_SOURCES,
  type LinkDeps,
  linkProjectRepository,
  listCodeAgents,
  listGithubEvents,
  listProjectRepositories,
  listPullRequestChecks,
  listSandboxBuilds,
  loadSetupStatus,
  MAX_EVENT_LIMIT,
  MAX_LISTED_CHECKS,
  type NotifyChoice,
  openSetupPullRequest,
  type PullRequestCheckView,
  projectOrganizationId,
  provisionCiKey,
  type RepositorySetupDeps,
  ratelBuilds,
  readCommitChange,
  redetectRepository,
  repositoryConnectionDeps,
  repositoryLinkDeps,
  repositorySetupDeps,
  SANDBOX_PATHS,
  type SandboxBuildView,
  type SetupRefusal,
  type SetupStatus,
  type SimulatedAgentView,
  type StartSandboxBuildResult,
  setImageSource,
  setSandboxBuildNotify,
  setSandboxPath,
  slackNotifyOptions,
  startSandboxBuild,
  startSourceBuildFor,
  unlinkProjectRepository,
  updateCodeAgent,
} from "@/lib/views/repositories";

/** Whether a full-access key of the organization acts as its admin. */
export type KeysActAsAdmin = (organizationId: string) => Promise<boolean>;

/**
 * The linked GitHub repositories of a project, as Settings > Repositories shows and changes them.
 * Connecting the Ratel GitHub App needs a browser (GitHub's install page or its authorization):
 * the console's `Connect GitHub`. An installation is connected to the organization, so each of its
 * projects can link a repository from it.
 */
export interface RepositoryOperationDeps {
  /** Whether a full-access key acts as an admin of the organization (`SessionPort.keysActAsAdmin`). */
  keysActAsAdmin: KeysActAsAdmin;
  links(): LinkDeps;
  connection: {
    /** The project's organization. */
    organizationOf(projectId: string): Promise<string | null>;
    disconnect(organizationId: string, installationId: number): Promise<DisconnectResult>;
  };
  codeAgents: {
    list(projectId: string, repositoryId?: number): Promise<CodeAgentList>;
    update(
      projectId: string,
      codeAgentId: string,
      patch: CodeAgentPatch,
    ): Promise<{ changed: string[] } | null>;
    redetect(projectId: string, repositoryId: number): Promise<{ jobId: string } | null>;
  };
  checks: {
    list(
      projectId: string,
      options: { repositoryId?: number; limit?: number },
    ): Promise<PullRequestCheckView[]>;
  };
  events: {
    list(projectId: string, filter: GithubEventFilter): Promise<GithubEventView[]>;
  };
  commits: {
    /** What a commit changed; null when no stored event names it in a linked repository. */
    get(
      projectId: string,
      input: { sha: string; repositoryId?: number },
    ): Promise<CommitChange | null>;
  };
  builds: {
    list(projectId: string): Promise<SimulatedAgentView[]>;
    /** `by`: the Ratel user who asks, null for an API key. */
    start(
      projectId: string,
      codeAgentId: string,
      notify: BuildNotify | null,
      by: string | null,
    ): Promise<StartSandboxBuildResult>;
    /** False also when the build holds another person's DM choice: only they change it. */
    setNotify(
      projectId: string,
      buildId: string,
      notify: BuildNotify | null,
      by: string | null,
    ): Promise<boolean>;
    /** The Slack channels that the app lists for the project's organization. */
    channels(projectId: string, userId: string): Promise<ReadonlyArray<{ id: string }>>;
  };
  setup: {
    status(projectId: string): Promise<SetupStatus>;
    deps(access: Parameters<typeof repositorySetupDeps>[0]): RepositorySetupDeps;
  };
  trackServerEvent: typeof trackServerEvent;
}

const defaultDeps: RepositoryOperationDeps = {
  keysActAsAdmin: editionKeysActAsAdmin,
  links: repositoryLinkDeps,
  connection: {
    organizationOf: (projectId) => projectOrganizationId(projectId),
    disconnect: (organizationId, installationId) =>
      disconnectInstallation({ organizationId, installationId }, repositoryConnectionDeps()),
  },
  codeAgents: {
    list: (projectId, repositoryId) => listCodeAgents(projectId, { repositoryId }),
    update: (projectId, codeAgentId, patch) => updateCodeAgent(projectId, codeAgentId, patch),
    redetect: (projectId, repositoryId) => redetectRepository(projectId, repositoryId),
  },
  checks: { list: (projectId, options) => listPullRequestChecks(projectId, options) },
  events: { list: (projectId, filter) => listGithubEvents(projectId, filter) },
  commits: { get: (projectId, input) => readCommitChange(projectId, input, commitChangeDeps()) },
  builds: {
    list: (projectId) => listSandboxBuilds(projectId),
    start: (projectId, codeAgentId, notify, by) =>
      startSandboxBuild(projectId, codeAgentId, { notify, by }),
    setNotify: (projectId, buildId, notify, by) =>
      setSandboxBuildNotify(projectId, buildId, notify, by),
    channels: async (projectId, userId) => (await slackNotifyOptions(projectId, userId)).channels,
  },
  setup: { status: (projectId) => loadSetupStatus(projectId), deps: repositorySetupDeps },
  trackServerEvent,
};

const repositoryIdParam = z
  .number()
  .int()
  .positive()
  .describe("GitHub's id of the repository. repository_list gives the ids.");

const notifyParam = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("dm") }),
    z.object({
      kind: z.literal("channel"),
      channelId: z
        .string()
        .regex(/^[CG][A-Z0-9]{6,20}$/)
        .describe("A Slack channel id. list_slack_channels gives the ids."),
    }),
  ])
  .nullable()
  .describe(
    "Who gets a Slack message when the build is ready or failed: dm (a direct message to you; needs a person signed in, not an API key), a channel, or null for nobody.",
  );

const INSTALL_HINT =
  "To reach more repositories, a person connects GitHub from Settings > Repositories in the console: a new installation, or one that exists on GitHub. The connection is for the whole organization.";

export function repositoryOperations(deps: RepositoryOperationDeps = defaultDeps): McpOperation[] {
  return [
    defineOperation({
      id: "repository_list",
      domain: "repositories",
      title: "List linked repositories",
      description:
        "Use this tool to see the GitHub repositories of a project. It returns this project's linked repositories with their installation and default branch, the GitHub App installations connected to the project's organization (each project of it sees the same ones), and the repositories of those installations that this project has not linked yet.",
      keywords: ["github", "repositories", "linked repositories", "github app"],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const [data, { agents }] = await Promise.all([
          listProjectRepositories(ctx.projectId, deps.links()),
          deps.codeAgents.list(ctx.projectId),
        ]);
        const built = new Set(agents.filter(ratelBuilds).map((agent) => agent.repositoryId));
        const next = !data.configured
          ? "The GitHub App is not set up on this install. An admin creates it in Settings > Repositories."
          : data.available.length > 0
            ? "Call repository_link with a repositoryId of available to link it."
            : INSTALL_HINT;
        const linked = data.linked.map((r) => ({ ...r, builds: built.has(r.repositoryId) }));
        return { data, hint: withBranches(linked, next) };
      },
    }),
    defineOperation({
      id: "repository_link",
      domain: "repositories",
      title: "Link a repository",
      description:
        "Use this tool to link a GitHub repository to a project, so Ratel reads its code at each commit. Give a repositoryId from the available list of repository_list: a repository of an installation connected to the project's organization. The link is for this project only. Ratel takes its name and default branch from GitHub. Changes data.",
      keywords: ["link repository", "connect repository"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({ ...projectScoped, repositoryId: repositoryIdParam }),
      async execute(ctx, params) {
        await requireAdmin(ctx, deps.keysActAsAdmin, "links a repository");
        const result = await linkProjectRepository(
          {
            projectId: ctx.projectId,
            repositoryId: params.repositoryId,
            linkedBy: actor(ctx.auth),
          },
          deps.links(),
        );
        if (!result.ok) {
          throw result.reason === "not_configured"
            ? new McpOperationError("unavailable", "The GitHub App is not set up on this install.")
            : new McpOperationError(
                "not_found",
                `No installation connected to this project's organization has repository ${params.repositoryId}. ${INSTALL_HINT}`,
              );
        }
        await observe(deps, ctx, "feature.repositories.linked", {
          repository_id: params.repositoryId,
          created: result.created,
        });
        return { data: { repository: result.repository, created: result.created } };
      },
    }),
    defineOperation({
      id: "repository_unlink",
      domain: "repositories",
      title: "Unlink a repository",
      description:
        "Use this tool to unlink a GitHub repository from a project. Ratel stops reading it for this project only; the organization keeps its GitHub connection. The commits it recorded stay. Changes data.",
      keywords: ["unlink repository", "disconnect repository"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({ ...projectScoped, repositoryId: repositoryIdParam }),
      async execute(ctx, params) {
        await requireAdmin(ctx, deps.keysActAsAdmin, "unlinks a repository");
        const removed = await unlinkProjectRepository(
          { projectId: ctx.projectId, repositoryId: params.repositoryId },
          deps.links(),
        );
        if (!removed) throw notFound("linked repository");
        await observe(deps, ctx, "feature.repositories.unlinked", {
          repository_id: params.repositoryId,
        });
        return { data: { unlinked: params.repositoryId } };
      },
    }),
    defineOperation({
      id: "repository_disconnect_installation",
      domain: "repositories",
      title: "Disconnect a GitHub installation",
      description:
        "Use this tool to disconnect a GitHub App installation from the project's organization, so no project of it links its repositories. Refused while a project links a repository through it: the error names those projects (unlink there first). The App stays installed on GitHub. Give an installationId from repository_list. Changes data.",
      keywords: ["disconnect github", "remove installation", "github connection"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        installationId: z
          .number()
          .int()
          .positive()
          .describe("GitHub's id of the installation. repository_list gives the ids."),
      }),
      async execute(ctx, params) {
        await requireAdmin(ctx, deps.keysActAsAdmin, "disconnects a GitHub installation");
        const organizationId =
          ctx.organizationId ?? (await deps.connection.organizationOf(ctx.projectId));
        if (!organizationId) throw notFound("project");
        const result = await deps.connection.disconnect(organizationId, params.installationId);
        if (!result.ok && result.reason === "linked") {
          throw new McpOperationError(
            "conflict",
            `These projects link repositories through installation ${params.installationId}: ${result.projects.join(", ")}. Unlink them first (repository_unlink in each project).`,
          );
        }
        if (!result.ok) throw notFound("connected installation");
        await observe(deps, ctx, "feature.repositories.installation_disconnected", {
          installation_id: params.installationId,
        });
        return {
          data: { disconnected: params.installationId },
          hint: "The installation stays on GitHub. To remove it there, uninstall the App on GitHub.",
        };
      },
    }),
    defineOperation({
      id: "code_agent_list",
      domain: "repositories",
      title: "List code agents",
      description:
        "Use this tool to see the agents Ratel found in the code of linked repositories: folder, entry point, framework, model, prompts, tools, Dockerfile, corrected fields, and the linked agent key with its source and confidence. codeKey is the agent key its code sets (one app can hold many). detections is each repository's last scan, with a problem when it could not read everything.",
      keywords: ["code agents", "detected agents", "agent code"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        repositoryId: repositoryIdParam.optional(),
      }),
      async execute(ctx, params) {
        const data = await deps.codeAgents.list(ctx.projectId, params.repositoryId);
        return {
          data,
          hint:
            data.agents.length > 0
              ? "Call code_agent_update to correct a field or the linked agent key."
              : "No code agent yet. Call code_agent_redetect with a repositoryId of repository_list.",
        };
      },
    }),
    defineOperation({
      id: "pull_request_check_list",
      domain: "repositories",
      title: "List pull request checks",
      description:
        "Use this tool to see the before/after checks of a project's pull requests, newest first. Each head commit has its state (waiting_image, running, done, skipped, timed_out, failed) and why, the evals of its sandbox that the change touches with the reason of each, the tools no eval tests, and per eval both runs and their comparison page. A late image restarts a timed_out check of the newest commit.",
      keywords: ["pull request", "before after", "pr check", "pr comment", "github"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        repositoryId: repositoryIdParam.optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LISTED_CHECKS)
          .optional()
          .describe(`How many checks, at most ${MAX_LISTED_CHECKS}. 20 when not given.`),
      }),
      async execute(ctx, params) {
        const checks = await deps.checks.list(ctx.projectId, {
          repositoryId: params.repositoryId,
          limit: params.limit,
        });
        return {
          data: { checks },
          hint:
            checks.length > 0
              ? "Call evals_compare with the after run and the before run as its baseline, or open compareHref in the console."
              : "No check yet. A check starts when a pull request of a linked repository opens or gets a new commit.",
        };
      },
    }),
    defineOperation({
      id: "github_event_list",
      domain: "repositories",
      title: "List GitHub events",
      description:
        "Use this tool to see what changed in a project's linked GitHub repositories: pushes, pull requests, reviews, releases, deployments and their statuses, finished workflow runs and check suites. Each event has its type, sha, branch, PR number, actor, environment, conclusion, time, the code agents a push changed, and a summary. Oldest first. Kept 90 days.",
      keywords: ["github events", "deployments", "pushes", "releases", "what changed", "commits"],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        types: z
          .array(z.enum(GITHUB_EVENT_TYPES))
          .optional()
          .describe("Only these event types. All types when not given."),
        since: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("Only events at or after this ISO 8601 time."),
        until: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("Only events at or before this ISO 8601 time."),
        codeAgentId: z
          .string()
          .uuid()
          .optional()
          .describe("Only pushes that changed this code agent's folder. code_agent_list gives it."),
        sha: z
          .string()
          .regex(/^[0-9a-fA-F]{7,40}$/)
          .optional()
          .describe("Only events of this commit: a full sha or a prefix of 7 or more characters."),
        repositoryId: repositoryIdParam.optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_EVENT_LIMIT)
          .optional()
          .describe(`How many events, at most ${MAX_EVENT_LIMIT}. 100 when not given.`),
      }),
      async execute(ctx, params) {
        const events = await deps.events.list(ctx.projectId, {
          types: params.types,
          since: params.since ? new Date(params.since) : undefined,
          until: params.until ? new Date(params.until) : undefined,
          codeAgent: params.codeAgentId,
          sha: params.sha,
          repositoryId: params.repositoryId,
          limit: params.limit,
        });
        return {
          data: { events },
          hint:
            events.length > 0
              ? "Call code_agent_list to name the code agents of codeAgentIds."
              : "No event matches. Ratel keeps the events of linked repositories that arrived after the link, for 90 days.",
        };
      },
    }),
    defineOperation({
      id: "github_commit_get",
      domain: "repositories",
      title: "Get a commit's change",
      description:
        "Use this tool to see what one commit of a linked GitHub repository changed: its head message, branch, author, how many commits its push held, and the changed files with their status and the start of each diff. It compares the commit with the push's previous head, or with its parent. The commit must be in a stored event: github_event_list gives the shas.",
      keywords: ["changed files", "commit message", "commit diff"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        sha: z
          .string()
          .regex(/^[0-9a-fA-F]{7,40}$/)
          .describe("The commit: a full sha or a prefix of 7 or more characters."),
        repositoryId: repositoryIdParam.optional(),
      }),
      async execute(ctx, params) {
        const change = await deps.commits.get(ctx.projectId, {
          sha: params.sha.toLowerCase(),
          repositoryId: params.repositoryId,
        });
        if (!change) throw notFound("stored event of this commit in a linked repository");
        return {
          data: change,
          hint: change.files
            ? "Call github_event_list with this sha for its deployments and checks."
            : (change.filesUnavailable ?? "GitHub did not give the changed files."),
        };
      },
    }),
    defineOperation({
      id: "code_agent_update",
      domain: "repositories",
      title: "Correct a code agent",
      description:
        "Use this tool to correct what Ratel found about a code agent: its name, entry point, framework, model, prompts, tools, Dockerfile or ratel.yaml path, or its linked agent key. A corrected field stays when Ratel reads the code again. An agentKey of null drops the link so Ratel decides again. Changes data.",
      keywords: ["correct code agent", "fix detected agent", "link agent key"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        codeAgentId: z
          .string()
          .uuid()
          .describe("The id of the code agent. code_agent_list gives it."),
        changes: codeAgentPatchSchema.describe(
          "The fields to set. Each one given is kept as yours: a new detection does not change it.",
        ),
      }),
      async execute(ctx, params) {
        const result = await deps.codeAgents.update(
          ctx.projectId,
          params.codeAgentId,
          params.changes,
        );
        if (!result) throw notFound("code agent");
        await observe(deps, ctx, "feature.repositories.code_agent_corrected", {
          code_agent_id: params.codeAgentId,
          fields: result.changed,
        });
        return { data: { codeAgentId: params.codeAgentId, changed: result.changed } };
      },
    }),
    defineOperation({
      id: "code_agent_redetect",
      domain: "repositories",
      title: "Detect code agents again",
      description:
        "Use this tool to make Ratel read a linked repository again at the head of its default branch and update its code agents. It queues a background job and returns its id for get_job_status. Fields a person corrected stay. Changes data.",
      keywords: ["detect agents again", "rescan repository"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({ ...projectScoped, repositoryId: repositoryIdParam }),
      async execute(ctx, params) {
        const queued = await deps.codeAgents.redetect(ctx.projectId, params.repositoryId);
        if (!queued) throw notFound("linked repository");
        await observe(deps, ctx, "feature.repositories.code_agents_redetected", {
          repository_id: params.repositoryId,
        });
        return {
          data: { repositoryId: params.repositoryId, jobId: queued.jobId },
          hint: "Call get_job_status with the jobId, then code_agent_list.",
        };
      },
    }),
    defineOperation({
      id: "sandbox_build_list",
      domain: "repositories",
      title: "List simulated sandbox builds",
      description:
        "Use this tool to see the simulated sandbox builds of the code agents on the simulated path, where the edition has a builder (Ratel Cloud); elsewhere the list is empty: per agent its newest build (state, why, spend in USD, faithfulness, log end), its active sandbox version, and its simulated tools with their source (recorded, code, generated).",
      keywords: ["sandbox build", "simulated sandbox", "builder", "faithfulness", "tool simulator"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const agents = await deps.builds.list(ctx.projectId);
        return {
          data: { agents },
          hint:
            agents.length > 0
              ? "Call sandbox_build_start with a codeAgentId to build again."
              : "No code agent is on the simulated path. Call repository_set_sandbox_path with path simulated.",
        };
      },
    }),
    defineOperation({
      id: "sandbox_build_start",
      domain: "repositories",
      title: "Build a simulated sandbox again",
      description:
        "Use this tool to start a new build of the simulated sandbox of one code agent, at the commit it was detected at, where the edition has a builder (Ratel Cloud); elsewhere it is refused. With fewer than 20 traces of its agent, the build waits for traces. Optional notify: a Slack message when it ends. Ratel pays the builder within the organization's daily budget. Changes data.",
      keywords: ["build again", "rebuild sandbox", "simulated sandbox"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        codeAgentId: z
          .string()
          .uuid()
          .describe("The id of a code agent on the simulated path. sandbox_build_list gives it."),
        notify: notifyParam.optional(),
      }),
      async execute(ctx, params) {
        const notify = await notifyOf(params.notify ?? null, ctx, deps);
        const started = await deps.builds.start(
          ctx.projectId,
          params.codeAgentId,
          notify,
          personOf(ctx),
        );
        if (!started.ok && started.reason === "builder_unavailable") {
          throw new McpOperationError("unavailable", BUILDER_UNAVAILABLE_MESSAGE, {
            reason: "builder_unavailable",
          });
        }
        if (!started.ok) throw notFound("simulated code agent");
        const { build } = started;
        await observe(deps, ctx, "feature.repositories.sandbox_build_started", {
          code_agent_id: params.codeAgentId,
          state: build.state,
        });
        return {
          data: { build },
          hint: "Call sandbox_build_list to follow the build.",
        };
      },
    }),
    defineOperation({
      id: "sandbox_build_set_notify",
      domain: "repositories",
      title: "Choose the Slack message of a sandbox build",
      description:
        "Use this tool to choose who gets a Slack message when one simulated sandbox build is ready or failed: a direct message to you, a channel, or nobody. Refused once the message was sent, and for a build where a teammate chose a direct message to them. Changes data.",
      keywords: ["build notification", "slack message", "sandbox build"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        buildId: z.string().uuid().describe("The id of a build. sandbox_build_list gives it."),
        notify: notifyParam,
      }),
      async execute(ctx, params) {
        const notify = await notifyOf(params.notify, ctx, deps);
        if (!(await deps.builds.setNotify(ctx.projectId, params.buildId, notify, personOf(ctx)))) {
          throw notFound("build whose Slack message is not sent yet");
        }
        await observe(deps, ctx, "feature.repositories.sandbox_build_notify_set", {
          build_id: params.buildId,
          kind: notify?.kind ?? "none",
        });
        return {
          data: { buildId: params.buildId, notify: notify?.kind ?? null },
          hint: "Call sandbox_build_list to follow the build.",
        };
      },
    }),
    defineOperation({
      id: "repository_setup_status",
      domain: "repositories",
      title: "Read the setup of linked repositories",
      description:
        "Use this tool to see where the setup of a project stands, as the setup wizard shows it: the step (connect, agents, paths, ci_key, workflow or done), and per linked repository whether the CI key is set, the setup pull request, and each code agent with its sandbox path, the proposed path, the build state of a simulated agent, and the prompt for the coding agent of an image agent.",
      keywords: ["repository setup", "wizard", "ci key", "sandbox path", "setup status"],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const status = await deps.setup.status(ctx.projectId);
        const repositories = status.repositories.map((r) => ({
          ...r,
          builds: r.agents.some(ratelBuilds),
        }));
        return { data: status, hint: withBranches(repositories, SETUP_HINTS[status.step]) };
      },
    }),
    defineOperation({
      id: "repository_set_sandbox_path",
      domain: "repositories",
      title: "Set the sandbox path of a code agent",
      description:
        "Use this tool to set how the sandbox of one code agent runs: image (the agent's own Dockerfile, pushed by its CI with ratel push --ci) or simulated (an environment that Ratel builds from the code and the traces), where the edition has a builder (Ratel Cloud); elsewhere simulated is refused. simulated also queues the build. Needs a project admin. Changes data.",
      keywords: ["sandbox path", "image", "simulated"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        codeAgentId: z
          .string()
          .uuid()
          .describe("The id of a code agent. repository_setup_status gives the ids."),
        path: z.enum(SANDBOX_PATHS).describe("image or simulated."),
      }),
      async execute(ctx, params) {
        const result = await setupWrite(
          deps,
          ctx,
          "feature.repositories.sandbox_path_set",
          (setup) =>
            setSandboxPath(
              {
                projectId: ctx.projectId,
                codeAgentId: params.codeAgentId,
                path: params.path,
                userId: actor(ctx.auth),
              },
              setup,
            ),
        );
        return {
          data: { path: result.path, buildQueued: result.buildQueued },
          hint: "Call repository_setup_status for the next step.",
        };
      },
    }),
    defineOperation({
      id: "repository_set_image_source",
      domain: "repositories",
      title: "Set where the image of a code agent comes from",
      description:
        "Use this tool to set where a code agent's image comes from: ratel_build (Ratel builds its Dockerfile at each commit, no secret, no workflow; needs a found Dockerfile, starts the first build) or ci (the workflow runs ratel push --ci). Both set the image path. Needs a project admin. Changes data.",
      keywords: [
        "image source",
        "build on ratel",
        "build in your ci",
        "dockerfile",
        "source build",
      ],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        codeAgentId: z
          .string()
          .uuid()
          .describe("The id of a code agent. repository_setup_status gives the ids."),
        source: z.enum(IMAGE_SOURCES).describe("ratel_build or ci."),
      }),
      async execute(ctx, params) {
        const result = await setupWrite(
          deps,
          ctx,
          "feature.repositories.image_source_set",
          (setup) =>
            setImageSource(
              {
                projectId: ctx.projectId,
                codeAgentId: params.codeAgentId,
                source: params.source,
                userId: actor(ctx.auth),
              },
              setup,
            ),
        );
        return {
          data: { source: result.source, buildId: result.buildId },
          hint: result.buildId
            ? "Call sandbox_build_list to follow the build."
            : "Call repository_setup_status for the next step.",
        };
      },
    }),
    defineOperation({
      id: "repository_start_source_build",
      domain: "repositories",
      title: "Start a build on Ratel of a code agent",
      description:
        "Use this tool to start the build on Ratel (Build on Ratel) of one code agent at the head of its repository's default branch: Ratel builds its Dockerfile, then checks the image and makes a ready sandbox version. A commit that has a build that did not fail reuses it. Refused for an agent whose image source is not ratel_build. Needs a project admin. Changes data.",
      keywords: ["source build", "build on ratel", "rebuild image", "docker build"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        codeAgentId: z
          .string()
          .uuid()
          .describe("The id of a code agent. repository_setup_status gives the ids."),
      }),
      async execute(ctx, params) {
        const result = await setupWrite(
          deps,
          ctx,
          "feature.repositories.source_build_started",
          (setup) =>
            startSourceBuildFor(
              {
                projectId: ctx.projectId,
                codeAgentId: params.codeAgentId,
                userId: actor(ctx.auth),
              },
              setup,
            ),
        );
        return { data: { buildId: result.buildId }, hint: "Call sandbox_build_list to follow it." };
      },
    }),
    defineOperation({
      id: "repository_provision_ci_key",
      domain: "repositories",
      title: "Set the CI key of a repository",
      description:
        "Use this tool to create the project API key of a linked repository's GitHub Actions and set it as the repository secret RATEL_API_KEY, sealed, through the GitHub App. A second call rotates the key and revokes the old one. The key is never returned. Needs a project admin. Changes data.",
      keywords: ["ci key", "repository secret", "ratel_api_key", "github actions", "rotate key"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({ ...projectScoped, repositoryId: repositoryIdParam }),
      async execute(ctx, params) {
        const result = await setupWrite(
          deps,
          ctx,
          "feature.repositories.ci_key_provisioned",
          (setup) =>
            provisionCiKey(
              {
                projectId: ctx.projectId,
                repositoryId: params.repositoryId,
                userId: actor(ctx.auth),
              },
              setup,
            ),
        );
        return {
          data: {
            secretName: result.secretName,
            keyPrefix: result.keyPrefix,
            rotated: result.rotated,
          },
          hint: "The repository's workflow can now read RATEL_API_KEY.",
        };
      },
    }),
    defineOperation({
      id: "repository_open_setup_pr",
      domain: "repositories",
      title: "Open the setup pull request",
      description:
        "Use this tool to open a pull request on a linked repository that adds the Ratel workflow, one file per image agent: ratel push --ci on each pull request and on the default branch, and the evals against their baselines on the default branch. Ratel writes only the branch ratel/setup. An open pull request gets a new commit and is returned again. Needs a project admin. Changes data.",
      keywords: ["setup pull request", "workflow", "github actions", "ratel.yml"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({ ...projectScoped, repositoryId: repositoryIdParam }),
      async execute(ctx, params) {
        const result = await setupWrite(
          deps,
          ctx,
          "feature.repositories.setup_pr_opened",
          (setup) =>
            openSetupPullRequest(
              {
                projectId: ctx.projectId,
                repositoryId: params.repositoryId,
                userId: actor(ctx.auth),
              },
              setup,
            ),
        );
        return {
          data: {
            pullRequest: result.pullRequest,
            reused: result.reused,
            workflows: result.workflows,
          },
          hint: "Merge the pull request on GitHub to start the workflow.",
        };
      },
    }),
  ];
}

/**
 * A hint that first names each linked repository's branch: what Ratel builds from it, or only that
 * it finds agents there when it builds none of them.
 */
function withBranches(
  repositories: ReadonlyArray<{ fullName: string; defaultBranch: string; builds: boolean }>,
  hint: string,
): string {
  const branches = buildBranchLines(repositories);
  return branches ? `${branches} ${hint}` : hint;
}

const SETUP_HINTS: Record<SetupStatus["step"], string> = {
  connect: `Link a repository with repository_link. ${INSTALL_HINT}`,
  agents: "Ratel is finding the code agents. Call code_agent_redetect to find them again.",
  paths: "Call repository_set_sandbox_path for each code agent without a sandbox path.",
  ci_key: "Call repository_provision_ci_key for each repository without a CI key.",
  workflow:
    "Give the setupPrompt of each image agent to a coding agent, or call repository_open_setup_pr.",
  done: "The setup is complete.",
};

const SETUP_ERRORS: Record<SetupRefusal, [McpOperationError["code"], string]> = {
  not_found: ["not_found", "Not found in this project."],
  not_admin: ["forbidden", "Only a project admin (or a key with full access) can do this."],
  restricted: ["forbidden", "A support session cannot change the setup."],
  not_configured: ["unavailable", "The GitHub App is not set up on this install."],
  not_installed: [
    "not_found",
    `The GitHub App is not installed on this repository. ${INSTALL_HINT}`,
  ],
  not_granted: [
    "forbidden",
    `This project's GitHub grant does not hold this repository with push access. ${INSTALL_HINT}`,
  ],
  bad_request: ["invalid_params", "This request is not valid."],
  key_refused: ["forbidden", "This project cannot have a new API key now."],
  repository_taken: [
    "conflict",
    "Another Ratel project already set up CI for this repository (its RATEL_API_KEY secret or its setup pull request). A repository has one CI setup: remove it from the other project first.",
  ],
  conflict: ["unavailable", "Another setup changed the key at the same time. Try again."],
  github_failed: [
    "unavailable",
    "GitHub refused the change. Check the App's access to the repository.",
  ],
  builder_unavailable: ["unavailable", BUILDER_UNAVAILABLE_MESSAGE],
};

/**
 * One write of the setup: the flag, the caller's role, the write, its event, and
 * `feature.repositories.setup_completed` when the write finished the setup.
 */
async function setupWrite<T extends { ok: true }>(
  deps: RepositoryOperationDeps,
  ctx: OperationContext,
  event: ServerEventName,
  write: (
    setup: RepositorySetupDeps,
  ) => Promise<T | { ok: false; reason: SetupRefusal; message?: string }>,
): Promise<T> {
  const organizationId = ctx.organizationId ?? authOrganizationId(ctx.auth);
  // The key checks (holds, "keys blocked until") read the organization: unknown, refuse.
  if (!organizationId) {
    throw new McpOperationError("forbidden", "This credential names no organization.", {
      reason: "no_organization",
    });
  }
  const setup = deps.setup.deps({
    organizationId,
    role: () => callerRole(ctx, deps.keysActAsAdmin),
    restricted: async () => false,
  });
  const before = await deps.setup.status(ctx.projectId);
  const result = await write(setup);
  if (!result.ok) {
    const [code, message] = SETUP_ERRORS[result.reason];
    throw new McpOperationError(code, result.message ?? message, { reason: result.reason });
  }
  const { ok: _ok, ...fields } = result as T & Record<string, unknown>;
  await observe(deps, ctx, event, pickIds(fields));
  if (finishedSetup(before, await deps.setup.status(ctx.projectId))) {
    await observe(deps, ctx, "feature.repositories.setup_completed", {});
  }
  return result;
}

/**
 * The caller's role in the project: a person's role in its organization, or, for a project key,
 * `admin` only when the key has full access and the edition says that only an admin can make
 * such a key (`keysActAsAdmin`). Where a member can make a full key, a key is a `member`.
 */
export async function callerRole(
  ctx: OperationContext,
  keysActAsAdmin: KeysActAsAdmin,
): Promise<"admin" | "member" | null> {
  if (ctx.auth.kind === "api-key") {
    const organizationId = ctx.organizationId ?? authOrganizationId(ctx.auth);
    if (!ctx.auth.scopes.includes("*") || !organizationId) return "member";
    return (await keysActAsAdmin(organizationId)) ? "admin" : "member";
  }
  const membership = ctx.organizationId ? membershipFor(ctx.auth, ctx.organizationId) : null;
  if (!membership) return null;
  return membership.role === "admin" ? "admin" : "member";
}

/**
 * Refuses a caller who is not an organization admin (`callerRole`): linking a repository lets
 * Ratel read its code, so it takes the same role as the repository setup.
 */
async function requireAdmin(
  ctx: OperationContext,
  keysActAsAdmin: KeysActAsAdmin,
  what: string,
): Promise<void> {
  if ((await callerRole(ctx, keysActAsAdmin)) === "admin") return;
  throw new McpOperationError("forbidden", `Only an organization admin ${what}.`);
}

/** The edition's answer (`SessionPort.keysActAsAdmin`); absent, no key acts as an admin. */
export async function editionKeysActAsAdmin(organizationId: string): Promise<boolean> {
  return (await composition.session.keysActAsAdmin?.(organizationId)) ?? false;
}

/** Only flags and ids go to the event: never a key, a prompt or a path. */
function pickIds(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => typeof value === "boolean"),
  );
}

async function observe(
  deps: RepositoryOperationDeps,
  ctx: OperationContext,
  event: ServerEventName,
  fields: Record<string, unknown>,
): Promise<void> {
  ctx.logger.info({ ...fields, surface: "mcp" }, event);
  await deps.trackServerEvent(event, mcpEventContext(ctx), { ...fields, surface: "mcp" });
}

/**
 * The `notify` of a choice: a DM is for the person calling, so an API key cannot choose one, and a
 * channel is one that the app lists, so nobody makes Ratel post into a channel of their choice.
 */
async function notifyOf(
  choice: NotifyChoice,
  ctx: OperationContext,
  deps: RepositoryOperationDeps,
): Promise<BuildNotify | null> {
  const person = personOf(ctx);
  const resolved = buildNotifyOf(choice, person);
  if (resolved.ok && choice?.kind === "channel") {
    const channels = await deps.builds.channels(ctx.projectId, person ?? "");
    if (!channelListed(choice, channels)) {
      throw new McpOperationError(
        "invalid_params",
        "Choose a channel that list_slack_channels returns.",
        { reason: "unlisted_channel" },
      );
    }
  }
  if (resolved.ok) return resolved.notify;
  throw new McpOperationError(
    "invalid_params",
    resolved.error === "no_person"
      ? "A direct message needs a person signed in; an API key can choose a channel."
      : "That is not a Slack channel id.",
    { reason: resolved.error },
  );
}

/** The Ratel user behind the call (their `externalId`), or null for an API key. */
function personOf(ctx: OperationContext): string | null {
  return ctx.auth.kind === "oauth" ? ctx.auth.externalUserId : null;
}

export function actor(auth: McpAuthContext): string {
  if (auth.kind === "project-agent") return `mcp:agent:${auth.projectId}`;
  return auth.kind === "api-key" ? `mcp:key:${auth.apiKeyId}` : auth.userId;
}
