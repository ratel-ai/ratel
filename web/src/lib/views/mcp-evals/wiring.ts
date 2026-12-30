import { getConfig } from "@/config";
import { MCP_SERVER_BUILD_JOB, SANDBOX_IMAGE_BUILD_JOB } from "@/lib/jobs/kinds";
import { enqueueJob } from "@/lib/jobs/queries";
import { getDb } from "@/lib/platform/db/client";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { sealedSecretsKey } from "@/lib/platform/sealed-secrets";
import { usageLimits } from "@/lib/platform/usage-limits";
import { createDrizzleDatasetStore } from "../evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "../evals/adapters/drizzle-eval-store";
import { createTraceSource } from "../evals/adapters/trace-source";
import { readOnlyTools } from "../evals/console-deps";
import { loadTurnContent } from "../evals/turn-content";
import { createDrizzleDailySpend } from "../repositories/budget/daily-spend";
import { configuredGitHubApp } from "../repositories/github/app";
import { sourceBuildReads } from "../repositories/source-build/adapters/drizzle";
import { bundleStore } from "../sandboxes/adapters/bundle-store-from-env";
import { createDrizzleSecretStore } from "../sandboxes/adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "../sandboxes/adapters/drizzle-version-store";
import { sandboxProviderKind } from "../sandboxes/adapters/provider-from-env";
import { runDeps } from "../sandboxes/run-deps";
import { getRun, startRun } from "../sandboxes/runs";
import { agentBudget } from "./agent/budget";
import { claudeAgentModel } from "./agent/claude";
import { referenceAgent } from "./agent/reference-agent";
import type { ServerBuildDeps } from "./build";
import { systemDns } from "./egress";
import { productionHosts } from "./production-hosts";
import type { McpEvalDeps } from "./service";
import { createMcpEvalStore } from "./store";
import { serverTraces, turnsOfProject } from "./trace-cases";
import { hasTraceRows, traceConsent } from "./trace-consent";

/** The evals of MCP servers over the real database, provider and traces. */
export function mcpEvalDeps(): McpEvalDeps {
  const db = getDb();
  const runs = { ...runDeps(), versions: createDrizzleVersionStore(db, "mcp_servers") };
  return {
    store: createMcpEvalStore(db),
    versions: runs.versions,
    secrets: createDrizzleSecretStore(db),
    sealingKey: () => sealedSecretsKey(),
    productionHosts: (projectId, serverKey) => productionHosts(projectId, serverKey, new Date()),
    dns: systemDns(),
    traceConsent: (projectId) => traceConsent(projectId, db),
    hasTraceRows: (projectId, versionIds) => hasTraceRows(projectId, versionIds, db),
    providerProblem: () => providerProblem(),
    startRun: (versionId, input, options) => startRun(versionId, input, options, runs),
    getRun: (projectId, runId) => getRun(projectId, runId, runs),
    queueBuild,
    evals: createDrizzleEvalStore(db),
    datasets: createDrizzleDatasetStore(db),
    traceCases: {
      serverTraces: (projectId, serverKey, limit) => serverTraces(projectId, serverKey, limit),
      turnsOfTraces: createTraceSource(db, { readOnlyTools, now: () => new Date() }).turnsOfTraces,
      loadTurn: loadTurnContent,
    },
    turnsOfProject: (projectId, turnIds) => turnsOfProject(projectId, turnIds, db),
    agent: referenceAgent({
      modelFor: claudeAgentModel,
      budget: agentBudget({
        limits: usageLimits(),
        spend: createDrizzleDailySpend(db, "mcp_eval_agent"),
        now: () => new Date(),
      }),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => new Date(),
    }),
    now: () => new Date(),
  };
}

/**
 * Why this deployment runs no MCP server, or null. The local Docker provider takes the network
 * policy of a VM and does not apply it, so it runs a server only with a setting of its own.
 */
export function providerProblem(
  config = getConfig(),
  nodeEnv: string | undefined = process.env.NODE_ENV,
): string | null {
  const picked = sandboxProviderKind(config, nodeEnv);
  if (picked.kind === "none") return "Sandboxes are not configured on this deployment.";
  if (picked.kind === "refused") return picked.reason;
  if (picked.kind === "local-docker" && !config.sandboxes.mcpEvalsOnLocalDocker) {
    return "The local Docker provider applies no network policy. Evals of MCP servers run on it only with MCP_EVALS_ON_LOCAL_DOCKER=1, for development.";
  }
  return null;
}

export function serverBuildDeps(): ServerBuildDeps {
  const db = getDb();
  return {
    store: createMcpEvalStore(db),
    app: configuredGitHubApp(),
    versions: createDrizzleVersionStore(db, "mcp_servers"),
    bundles: bundleStore(),
    limits: usageLimits(),
    organizationIdOf: async (projectId) =>
      (await getOrganizationByProjectId(projectId))?.id ?? null,
    builtToday: sourceBuildReads(db).startedToday,
    queueImage: async (projectId, versionId) => {
      await enqueueJob({ projectId, kind: SANDBOX_IMAGE_BUILD_JOB, payload: { versionId } });
    },
    now: () => new Date(),
  };
}

export async function queueBuild(projectId: string): Promise<void> {
  await enqueueJob({ projectId, kind: MCP_SERVER_BUILD_JOB, payload: {} });
}
