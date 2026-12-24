import type { DetectionStatus } from "../repositories/code-agents/status";

/**
 * What a person can test: each agent and each MCP server that Ratel found in the linked
 * repositories, in one list. "New sandbox", "New eval" and the MCP tool `evals_target_list` start
 * from it. Pure: `load.ts` reads the rows, and the client filters them.
 */
export type TargetKind = "agent" | "mcp_server";
export type TargetState = "ready" | "needs_setup" | "cannot_run";

export type EvalTarget = {
  kind: TargetKind;
  id: string;
  /** The name that the map and the traces use, else the name in the code. */
  name: string;
  /** The name in the code, when it is not `name`. */
  codeName: string | null;
  repositoryId: number;
  repository: string;
  /** The folder of an agent, or the entry point of a server. */
  place: string;
  state: TargetState;
  /** Why it is not ready, with the next step. Null when it is. */
  reason: string | null;
  /** The sandbox of an agent that is ready: what an eval runs on. */
  sandbox: string | null;
};

export type AgentRow = {
  id: string;
  name: string;
  /** The agent key that its code sets. */
  codeKey: string | null;
  /** The agent key of the traces that it is linked to. */
  linkedKey: string | null;
  repositoryId: number;
  repository: string;
  folder: string;
  dockerfilePath: string | null;
  configPath: string | null;
  /** The sandbox that a build of Ratel made, when it is ready. */
  sandbox: string | null;
  /** The CI of the customer pushes its image: Ratel cannot tell which sandbox is its own. */
  pushedByCi: boolean;
};

export type ServerRow = {
  id: string;
  name: string;
  codeName: string | null;
  repositoryId: number;
  repository: string;
  entryPoint: string;
  problem: { reason: string; message: string; next: string } | null;
  /** The tools that Ratel read from the running server. */
  toolCount: number;
};

/** A linked repository with what the last detection found in it. */
export type TargetRepository = {
  repositoryId: number;
  repository: string;
  agents: number;
  servers: number;
  /** `unknown`: no detection that Ratel can read, or one that did not finish. */
  reading: "running" | "done" | "unknown";
};

const ORDER: Record<TargetState, number> = { ready: 0, needs_setup: 1, cannot_run: 2 };

export function evalTargets(input: {
  agents: readonly AgentRow[];
  servers: readonly ServerRow[];
  /** Ratel makes a simulated sandbox from the code (`sandboxBuilderAvailable`). */
  builder: boolean;
}): EvalTarget[] {
  return [
    ...input.agents.map((agent) => agentTarget(agent, input.builder)),
    ...input.servers.map(serverTarget),
  ].sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name));
}

/** The targets that hold every word of the search. */
export function filterTargets<T extends EvalTarget>(targets: readonly T[], search: string): T[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return targets.filter(({ name, codeName, repository, place }) => {
    const text = `${name} ${codeName ?? ""} ${repository} ${place}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function targetRepositories(
  links: ReadonlyArray<{ repositoryId: number; repository: string }>,
  targets: readonly EvalTarget[],
  detections: Readonly<Record<number, DetectionStatus>>,
): TargetRepository[] {
  return links
    .map(({ repositoryId, repository }) => {
      const own = targets.filter((target) => target.repositoryId === repositoryId);
      const agents = own.filter(({ kind }) => kind === "agent").length;
      return {
        repositoryId,
        repository,
        agents,
        servers: own.length - agents,
        reading: readingOf(detections[repositoryId]),
      };
    })
    .sort(
      (a, b) =>
        Number(b.agents + b.servers > 0) - Number(a.agents + a.servers > 0) ||
        a.repository.localeCompare(b.repository),
    );
}

function agentTarget(agent: AgentRow, builder: boolean): EvalTarget {
  const name = agent.linkedKey ?? agent.codeKey ?? agent.name;
  return {
    kind: "agent",
    id: agent.id,
    name,
    codeName: agent.name === name ? null : agent.name,
    repositoryId: agent.repositoryId,
    repository: agent.repository,
    place: agent.folder || "Repository root",
    state: agent.sandbox ? "ready" : "needs_setup",
    reason: agent.sandbox ? null : needOf(agent, builder),
    sandbox: agent.sandbox,
  };
}

function needOf({ pushedByCi, configPath }: AgentRow, builder: boolean): string {
  if (pushedByCi) return "Your CI pushes its image. Look for its sandbox in Sandboxes.";
  return builder || configPath ? "No sandbox yet." : "No ratel.yaml in the code yet.";
}

function serverTarget(server: ServerRow): EvalTarget {
  const { id, name, codeName, repositoryId, repository, entryPoint, problem } = server;
  const ready = problem === null && server.toolCount > 0;
  return {
    kind: "mcp_server",
    id,
    name,
    codeName,
    repositoryId,
    repository,
    place: entryPoint,
    state: problem ? "cannot_run" : ready ? "ready" : "needs_setup",
    reason: problem
      ? `${problem.message} ${problem.next}`
      : ready
        ? null
        : "Ratel did not read its tools yet.",
    sandbox: null,
  };
}

function readingOf(detection: DetectionStatus | undefined): TargetRepository["reading"] {
  if (detection?.state === "queued" || detection?.state === "running") return "running";
  return detection?.state === "done" ? "done" : "unknown";
}
