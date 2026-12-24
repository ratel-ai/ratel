import { getDb } from "@/lib/platform/db/client";
import { listServers } from "../mcp-evals/service";
import { createMcpEvalStore } from "../mcp-evals/store";
import {
  agentsWithSandbox,
  listDetectionStatuses,
  listRepositoryLinks,
  readCodeAgents,
  sandboxBuilderAvailable,
} from "../repositories";
import { type EvalTarget, evalTargets, type TargetRepository, targetRepositories } from "./targets";

export type EvalTargetList = { targets: EvalTarget[]; repositories: TargetRepository[] };

/**
 * The agents and the MCP servers of the repositories that the project links. A caller checks the
 * `evals` switch and the access to the project before. It reads no trace and asks GitHub nothing.
 */
export async function loadEvalTargets(
  projectId: string,
  db: ReturnType<typeof getDb> = getDb(),
  builderAvailable: (projectId: string) => Promise<boolean> = sandboxBuilderAvailable,
): Promise<EvalTargetList> {
  const [links, agents, withSandbox, servers, detections, builder] = await Promise.all([
    listRepositoryLinks(projectId, db),
    readCodeAgents(projectId, {}, db),
    agentsWithSandbox(projectId, db),
    listServers(projectId, { store: createMcpEvalStore(db) }),
    listDetectionStatuses(projectId, db),
    builderAvailable(projectId),
  ]);
  const targets = evalTargets({
    agents: agents.flatMap((agent) =>
      // An unlinked repository has no name here, and the last detection did not find a missing one.
      agent.repository === null || agent.status === "missing"
        ? []
        : [
            {
              ...agent,
              repository: agent.repository,
              linkedKey: agent.link?.agentKey ?? null,
              hasSandbox: withSandbox.has(agent.id),
            },
          ],
    ),
    servers: servers.flatMap(({ serverId, repository, toolsRead, ...server }) =>
      repository === null ? [] : [{ ...server, id: serverId, repository, toolCount: toolsRead }],
    ),
    builder,
  });
  return {
    targets,
    repositories: targetRepositories(
      links.map(({ repositoryId, fullName }) => ({ repositoryId, repository: fullName })),
      targets,
      detections,
    ),
  };
}
