import type { Registration } from "@/lib/contracts/registry";
import {
  REPOSITORY_BEFORE_AFTER_JOB,
  REPOSITORY_DETECT_JOB,
  REPOSITORY_SANDBOX_BUILD_JOB,
  REPOSITORY_SOURCE_BUILD_JOB,
} from "@/lib/jobs/kinds";
import { drainProjectJobs } from "@/lib/jobs/store";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { runBeforeAfter } from "./before-after/check";
import { advanceChecks } from "./before-after/drain";
import { beforeAfterDeps, checkDrainDeps } from "./before-after/wiring";
import { liveBuildJobIds } from "./builder/adapters/drizzle";
import { type BuildJobPayload, runSandboxBuild } from "./builder/build";
import { advanceBuilds, BUILDER_PHASE_BACKSTOP_MS } from "./builder/drain";
import { notifyEndedBuilds } from "./builder/notify";
import { buildDrainDeps, buildJobDeps, buildNotifyDeps } from "./builder/wiring";
import { claudeFactsModel } from "./code-agents/adapters/claude-facts-model";
import { createDrizzleCodeAgentStore } from "./code-agents/adapters/drizzle-store";
import { runDetectJob } from "./code-agents/job";
import { detectMcpServers } from "./code-mcp-servers/detect";
import { codeMcpServersEnabled } from "./code-mcp-servers/gate";
import { linkMcpServers } from "./code-mcp-servers/link";
import { codeMcpServerLinkStore, codeMcpServerStore } from "./code-mcp-servers/store";
import { sweepGithubEvents } from "./events/store";
import { configuredGitHubApp } from "./github/app";
import { loadGitHubAppSettings } from "./github/settings";
import { linkCodeAgents, linkUnlinkedAgents, oncePer, traceKeysOf } from "./links/link-agents";
import { cachedRead, type RepositoryTag } from "./links/release-tags";
import { codeAgentLinkStore, traceCommitStore } from "./links/store";
import { type LinkedRepository, recordTraceCommits } from "./links/trace-commits";
import { recordToolCalls } from "./simulators/record";
import { recordDeps } from "./simulators/wiring";
import { liveSourceBuildJobIds } from "./source-build/adapters/drizzle";
import { runSourceBuild, type SourceBuildJobPayload } from "./source-build/build";
import { SOURCE_BUILD_BACKSTOP_MS } from "./source-build/drain";
import { sourceBuildDeps } from "./source-build/wiring";
import { listRepositoryLinks } from "./store";

/** The linking of code agents with no link runs at most once an hour per process. */
const linkingDue = oncePer(60 * 60_000);
/** The linking of the code's MCP servers with no link runs at most once an hour per process. */
const mcpServerLinkingDue = oncePer(60 * 60_000);
/** The recording of tool calls for the simulated tools runs at most every 10 minutes per process. */
const recordingDue = oncePer(10 * 60_000);
/** The sweep of GitHub events older than 90 days runs at most once an hour per process. */
const sweepDue = oncePer(60 * 60_000);

const tracesLog = getLogger("repositories/trace-commits");

/**
 * Each linked repository's tags, read from GitHub at most every 10 minutes per process: the
 * `trace_commits` step runs each minute and matches `service.version` to them.
 */
const repositoryTags = cachedRead(
  async (repository: LinkedRepository): Promise<RepositoryTag[]> => {
    await loadGitHubAppSettings();
    return (await configuredGitHubApp()?.listTags(repository)) ?? [];
  },
  {
    ttlMs: 10 * 60_000,
    fallback: [],
    keyOf: (repository) => `${repository.installationId}:${repository.fullName}`,
    onError: (repository, error) =>
      tracesLog.warn(
        { repository_id: repository.repositoryId, err: error },
        "repository tags not read; no release-tag commits for it for 10 minutes",
      ),
  },
);

/** The commit a `service.version` sha names in a repository, read at most once an hour. */
const repositoryCommit = cachedRead(
  async ({ repository, sha }: { repository: LinkedRepository; sha: string }) => {
    await loadGitHubAppSettings();
    return (await configuredGitHubApp()?.commitOf(repository, sha)) ?? null;
  },
  {
    ttlMs: 60 * 60_000,
    fallback: null,
    keyOf: ({ repository, sha }) => `${repository.installationId}:${repository.fullName}:${sha}`,
    onError: ({ repository }, error) =>
      tracesLog.warn({ repository_id: repository.repositoryId, err: error }, "commit not read"),
  },
);

/** Links a project's code agents to their agent keys, on the database. */
function linkAgents(projectId: string) {
  return linkCodeAgents(projectId, { ...codeAgentLinkStore(getDb()), now: () => new Date() });
}

/** Links the MCP servers of a project's code to their server keys, on the database. */
function linkServers(projectId: string) {
  return linkMcpServers(projectId, { ...codeMcpServerLinkStore(getDb()), now: () => new Date() });
}

/** The MCP servers' part of a detection: finds them, then links them. A failed linking waits an hour. */
async function detectAndLinkServers(input: Parameters<typeof detectMcpServers>[0]) {
  const result = await detectMcpServers(input, {
    store: codeMcpServerStore(getDb()),
    now: () => new Date(),
  });
  if (result.error === null) {
    await linkServers(input.projectId).catch((error: unknown) =>
      getLogger("repositories/code-mcp-servers").warn(
        { project_id: input.projectId, err: error },
        "MCP servers not linked after a detection; the hourly step links them",
      ),
    );
  }
  return result;
}

/**
 * What linked repositories contribute to the background machinery: `repository_detect`, the
 * detection of a repository's code agents at a commit (queued on link and on a push to the
 * default branch, then links its agents to their agent keys, and with `codeMcpServers` finds and links
 * its MCP servers), the hourly drain steps that link the code agents and the MCP servers still without
 * a link, the drain step that records the commit of each new trace,
 * `repository_before_after`, the eval runs before and after a pull request's head commit, and the
 * drain step `pull_request_checks` that times out, queues again and closes those checks, and the
 * drain step `tool_recordings` that records the tool calls of linked agent keys for the simulators,
 * and `repository_sandbox_build` (on its own lane) with the drain step `simulated_sandbox_builds`: the build
 * of a code agent's simulated sandbox, and the hourly drain step `github_events_sweep` that deletes the
 * GitHub events older than 90 days.
 */
export const repositoriesRegistration: Registration = {
  jobs: {
    [REPOSITORY_DETECT_JOB]: async (job) => {
      await loadGitHubAppSettings();
      return runDetectJob(job.projectId, job.payload, {
        app: configuredGitHubApp(),
        link: async (projectId, repositoryId) =>
          (await listRepositoryLinks(projectId)).find((l) => l.repositoryId === repositoryId) ??
          null,
        linkAgents,
        mcpServers: (await codeMcpServersEnabled(job.projectId)) ? detectAndLinkServers : undefined,
        traceKeys: (projectId) =>
          traceKeysOf(projectId, { ...codeAgentLinkStore(getDb()), now: () => new Date() }),
        model: claudeFactsModel(),
        store: createDrizzleCodeAgentStore(getDb()),
        now: () => new Date(),
      });
    },
    [REPOSITORY_BEFORE_AFTER_JOB]: async (job) => {
      await loadGitHubAppSettings();
      return runBeforeAfter(job.projectId, job.payload, beforeAfterDeps());
    },
    [REPOSITORY_SANDBOX_BUILD_JOB]: async (job) => {
      await loadGitHubAppSettings();
      return runSandboxBuild(
        job.projectId,
        job.payload as BuildJobPayload,
        await buildJobDeps(job.projectId),
      );
    },
    [REPOSITORY_SOURCE_BUILD_JOB]: async (job) => {
      await loadGitHubAppSettings();
      return runSourceBuild(job.projectId, job.payload as SourceBuildJobPayload, sourceBuildDeps());
    },
  },
  // A build job runs for up to 25 minutes, a source build for up to 20: the reaper spares each while
  // it is in time.
  liveJobs: async () => [
    ...(await liveBuildJobIds(getDb(), new Date(Date.now() - BUILDER_PHASE_BACKSTOP_MS))),
    ...(await liveSourceBuildJobIds(getDb(), new Date(Date.now() - SOURCE_BUILD_BACKSTOP_MS))),
  ],
  // A build runs `ratel push`, which waits for the image build on the builds lane: a lane of its own,
  // so the two never wait for each other.
  workerLanes: () => [
    {
      name: "repository_builds",
      concurrency: 1,
      step: () =>
        drainProjectJobs(undefined, undefined, { kinds: { only: [REPOSITORY_SANDBOX_BUILD_JOB] } }),
    },
    // A source build runs the image build in its own job (`docker build`, snapshot, smoke check).
    {
      name: "repository_source_builds",
      concurrency: 2,
      step: () =>
        drainProjectJobs(undefined, undefined, { kinds: { only: [REPOSITORY_SOURCE_BUILD_JOB] } }),
    },
  ],
  drainSteps: [
    {
      name: "code_agent_links",
      phase: "after",
      run: async () => {
        if (!linkingDue()) return { skipped: true };
        return linkUnlinkedAgents({
          projectsWithUnlinked: () => codeAgentLinkStore(getDb()).projectsWithUnlinked(),
          link: linkAgents,
        });
      },
    },
    {
      name: "code_mcp_server_links",
      phase: "after",
      run: async () => {
        if (!mcpServerLinkingDue()) return { skipped: true };
        return linkUnlinkedAgents({
          projectsWithUnlinked: async () => {
            const projects = await codeMcpServerLinkStore(getDb()).projectsWithUnlinked();
            const on = await Promise.all(projects.map((id) => codeMcpServersEnabled(id)));
            return projects.filter((_, i) => on[i]);
          },
          link: linkServers,
        });
      },
    },
    {
      name: "trace_commits",
      phase: "after",
      run: () =>
        recordTraceCommits({
          ...traceCommitStore(getDb()),
          tags: repositoryTags,
          commit: (repository, sha) => repositoryCommit({ repository, sha }),
          now: () => new Date(),
        }),
    },
    {
      name: "pull_request_checks",
      phase: "after",
      run: () => advanceChecks(checkDrainDeps()),
    },
    {
      name: "simulated_sandbox_builds",
      phase: "after",
      run: async () => {
        const moved = await advanceBuilds(buildDrainDeps());
        // After the moves: a build that just ended gets its Slack message in the same run.
        const notified = await notifyEndedBuilds(buildNotifyDeps());
        return { ...moved, notified: notified.sent, notifyFailed: notified.failed };
      },
    },
    {
      name: "tool_recordings",
      phase: "after",
      run: async () => {
        if (!recordingDue()) return { skipped: true };
        return recordToolCalls(recordDeps());
      },
    },
    {
      name: "github_events_sweep",
      phase: "after",
      run: async () => {
        if (!sweepDue()) return { skipped: true };
        return sweepGithubEvents(new Date());
      },
    },
  ],
};
