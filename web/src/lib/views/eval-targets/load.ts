import { getDb } from "@/lib/platform/db/client";
import { listServers } from "../mcp-evals/service";
import { createMcpEvalStore } from "../mcp-evals/store";
import {
  listDetectionStatuses,
  listRepositoryLinks,
  readCodeAgents,
  sandboxBuilderAvailable,
  sandboxesOfAgents,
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
  const [links, agents, sandboxes, servers, detections, builder] = await Promise.all([
    listRepositoryLinks(projectId, db),
    readCodeAgents(projectId, {}, db),
    sandboxesOfAgents(projectId, db),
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
              sandbox: sandboxes.get(agent.id) ?? null,
              pushedByCi: agent.sandboxPath === "image" && agent.imageSource !== "ratel_build",
            },
          ],
    ),
    servers: servers.flatMap(({ serverId, repository, toolsRead, ...server }) =>
      // As an agent: the last detection did not find it.
      repository === null || server.problem?.reason === "missing"
        ? []
        : [{ ...server, id: serverId, repository, toolCount: toolsRead }],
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
