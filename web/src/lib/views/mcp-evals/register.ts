import type { Registration } from "@/lib/contracts/registry";
import { MCP_SERVER_BUILD_JOB } from "@/lib/jobs/kinds";
import { getDb } from "@/lib/platform/db/client";
import { evalsEnabledForProject } from "../evals/gate";
import { runServerBuilds } from "./build";
import { createMcpEvalStore } from "./store";
import { queueBuild, serverBuildDeps } from "./wiring";

/** A build that waits longer than this lost its job. */
const UNQUEUED_MS = 2 * 60_000;

/**
 * What the evals of MCP servers contribute to the background machinery: the job that stores the
 * source of a server, and a drain step that queues it again when it was lost. The image build and
 * the trials run in the machinery of sandboxes and evals.
 */
export const mcpEvalsRegistration: Registration = {
  jobs: {
    [MCP_SERVER_BUILD_JOB]: async ({ projectId }) =>
      (await evalsEnabledForProject(projectId))
        ? runServerBuilds(projectId, serverBuildDeps())
        : { built: 0, failed: 0 },
  },
  drainSteps: [
    {
      name: "mcp_server_builds",
      phase: "before",
      run: async () => {
        const before = new Date(Date.now() - UNQUEUED_MS);
        let queued = 0;
        for (const id of await createMcpEvalStore(getDb()).projectsWithAskedBuilds(before)) {
          if (!(await evalsEnabledForProject(id))) continue;
          await queueBuild(id);
          queued += 1;
        }
        return { queuedServerBuilds: queued };
      },
    },
  ],
};
