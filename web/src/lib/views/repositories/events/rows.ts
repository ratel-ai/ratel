import { createHash } from "node:crypto";
import { inFolder } from "../builder/domain/rebuild";
import type { NormalizedGithubEvent } from "./normalize";
import type { GithubEventInput } from "./store";

/**
 * A code agent with its folder in the repository (`""` is the root). `appFolder` is the folder of
 * its app, for an agent found by its agent key (its `folder` is then its entry point's folder).
 */
export type AgentFolder = { id: string; folder: string; appFolder?: string };

/**
 * The row of a normalized event for one project. `agents` are that project's code agents of the
 * event's repository: the ones whose folder holds a changed path are the event's code agents.
 */
export function eventRow(
  event: NormalizedGithubEvent,
  projectId: string,
  deliveryId: string,
  agents: readonly AgentFolder[],
): GithubEventInput {
  return {
    projectId,
    repositoryId: event.repositoryId,
    deliveryId,
    type: event.type,
    action: event.action,
    sha: event.sha,
    branch: event.branch,
    pullRequest: event.pullRequest,
    actorLogin: event.actorLogin,
    environment: event.environment,
    conclusion: event.conclusion,
    occurredAt: event.occurredAt,
    codeAgentIds: event.paths ? codeAgentIdsFor(event.paths, agents) : [],
    summary: { repository: event.repositoryName, ...event.summary },
  };
}

/**
 * The code agents whose folder holds at least one of the paths, in the order given. A path that
 * no agent's folder holds, in an app of agents found by key (a shared helper), is each of them.
 */
export function codeAgentIdsFor(
  paths: readonly string[],
  agents: readonly AgentFolder[],
): string[] {
  const shared = paths.filter((path) => !agents.some((agent) => inFolder(agent.folder, path)));
  return agents
    .filter(
      (agent) =>
        paths.some((path) => inFolder(agent.folder, path)) ||
        (agent.appFolder !== undefined &&
          shared.some((path) => inFolder(agent.appFolder as string, path))),
    )
    .map((agent) => agent.id);
}

/** The id of a delivery without `X-GitHub-Delivery`: a hash of its event name and payload. */
export function payloadDeliveryId(name: string, payload: unknown): string {
  const hash = createHash("sha256").update(name).update(JSON.stringify(payload)).digest("hex");
  return `payload:${hash.slice(0, 32)}`;
}
