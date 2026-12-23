import { z } from "zod";
import type { ServerDetection } from "../code-mcp-servers/detect";
import type { GitHubApp } from "../github/port";
import { type RepositorySnapshot, readRepositoryAt } from "../github/read";
import type { ProjectRepositoryRow } from "../schema";
import { type DetectDeps, type DetectResult, detectCodeAgents } from "./detect";

/**
 * The `repository_detect` job: detects the code agents of one linked repository. A link queues it
 * with no commit (the head of the default branch is read then); a push to the default branch
 * queues it with the pushed commit.
 */

export type DetectJobPayload = { repositoryId: number; sha?: string };

export type DetectJobDeps = DetectDeps & {
  app: GitHubApp | null;
  link(projectId: string, repositoryId: number): Promise<ProjectRepositoryRow | null>;
  /** Links the project's code agents to their agent keys once they are stored. */
  linkAgents?(projectId: string): Promise<{ linked: number }>;
  /** Finds and links the MCP servers of the same commit (`codeMcpServers`); absent with the flag off. */
  mcpServers?(input: {
    projectId: string;
    repositoryId: number;
    snapshot: RepositorySnapshot;
  }): Promise<ServerDetection>;
};

const payloadSchema = z.object({
  repositoryId: z.number().int().positive(),
  sha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
});

export async function runDetectJob(
  projectId: string,
  payload: unknown,
  deps: DetectJobDeps,
): Promise<
  (DetectResult & { linked?: number; mcpServers?: ServerDetection }) | { skipped: string }
> {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) throw new Error("repository_detect: unreadable payload");
  const { repositoryId, sha } = parsed.data;
  if (!deps.app) return { skipped: "no GitHub App" };
  const link = await deps.link(projectId, repositoryId);
  if (!link) return { skipped: "repository not linked" };
  if (link.installationId === null) return { skipped: "repository not installed" };
  const commit =
    sha ??
    (await deps.app.branchHead(
      { installationId: link.installationId, fullName: link.fullName },
      link.defaultBranch,
    ));
  // The agents and the servers search the same download.
  const snapshot = await readRepositoryAt(link, commit, deps.app, {
    oneDownload: deps.mcpServers !== undefined,
  });
  const agents = await detectCodeAgents({ projectId, repositoryId, snapshot }, deps);
  const mcpServers = await deps.mcpServers?.({ projectId, repositoryId, snapshot });
  const result = { ...agents, ...(mcpServers ? { mcpServers } : {}) };
  if (!deps.linkAgents) return result;
  // The detection is stored: a failed linking is retried by the hourly drain step.
  const linked = await deps.linkAgents(projectId).catch(() => ({ linked: 0 }));
  return { ...result, linked: linked.linked };
}
