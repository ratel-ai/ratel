import type { TraceKeys } from "../code-agents/detect";
import type { KeyRelation } from "../code-agents/domain/key-anchors";
import {
  type AgentKeyProfile,
  type CodeAgentProfile,
  chooseLinks,
  type LinkChoice,
  type LinkSource,
} from "./score";

/**
 * Links each code agent of a project to its Ratel agent key: the scoring of `score.ts` over the
 * agent keys its spans showed in the last 7 days. It runs after each detection, and each hour for
 * the projects whose code agents have no link yet, so a key that appears later gets linked. A
 * `manual` link is never replaced, and its key goes to no other code agent. Each link keeps its
 * reasons, and each code agent left unlinked keeps why (a tie, a conflict, too little evidence).
 */

export const OBSERVATION_WINDOW_MS = 7 * 24 * 60 * 60_000;

export type StoredLink = { codeAgentId: string; agentKey: string; source: LinkSource };

export type LinkAgentsDeps = {
  /** The code agents of the project that the last detection found. */
  agents(projectId: string): Promise<CodeAgentProfile[]>;
  agentKeys(projectId: string, since: Date): Promise<AgentKeyProfile[]>;
  links(projectId: string): Promise<StoredLink[]>;
  /**
   * Writes each link, except over a manual one, and replaces why the other code agents have none
   * (`choice.unlinked`; an agent with a manual link has no such row).
   */
  save(projectId: string, choice: LinkChoice, now: Date): Promise<void>;
  now(): Date;
};

export async function linkCodeAgents(
  projectId: string,
  deps: LinkAgentsDeps,
): Promise<{ linked: number }> {
  const agents = await deps.agents(projectId);
  if (agents.length === 0) return { linked: 0 };
  const now = deps.now();
  const [keys, links] = await Promise.all([
    deps.agentKeys(projectId, new Date(now.getTime() - OBSERVATION_WINDOW_MS)),
    deps.links(projectId),
  ]);
  const manual = links.filter((link) => link.source === "manual");
  const fixed = new Set(manual.map((link) => link.codeAgentId));
  const chosen = chooseLinks(
    agents.filter((agent) => !fixed.has(agent.id)),
    keys,
    new Set(manual.map((link) => link.agentKey)),
    agents.filter((agent) => fixed.has(agent.id)).length,
  );
  await deps.save(projectId, chosen, now);
  return { linked: chosen.links.length };
}

/**
 * The agent keys the detection searches the code for: those of the same window as the linking,
 * with the keys they run under, and the links of the project's code agents.
 */
export async function traceKeysOf(
  projectId: string,
  deps: Pick<LinkAgentsDeps, "links" | "now"> & {
    keyRelations(projectId: string, since: Date): Promise<KeyRelation[]>;
  },
): Promise<TraceKeys> {
  const since = new Date(deps.now().getTime() - OBSERVATION_WINDOW_MS);
  const [keys, links] = await Promise.all([
    deps.keyRelations(projectId, since),
    deps.links(projectId),
  ]);
  return { keys, links };
}

/** Links the code agents that have no link yet, in each project that has some. */
export async function linkUnlinkedAgents(deps: {
  projectsWithUnlinked(): Promise<string[]>;
  link(projectId: string): Promise<{ linked: number }>;
}): Promise<{ projects: number; linked: number }> {
  let projects = 0;
  let linked = 0;
  for (const projectId of await deps.projectsWithUnlinked()) {
    projects++;
    linked += (await deps.link(projectId)).linked;
  }
  return { projects, linked };
}

/** A gate that opens at most once per `ms`: the drain ticks each minute, the linking each hour. */
export function oncePer(ms: number, now: () => number = Date.now): () => boolean {
  let last = Number.NEGATIVE_INFINITY;
  return () => {
    const at = now();
    if (at - last < ms) return false;
    last = at;
    return true;
  };
}
