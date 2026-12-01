import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { agentsEnabled } from "@/lib/agents/gate";
import { requestDeps } from "@/lib/agents/requests/wiring";
import { createDrizzleRoutineStore } from "@/lib/agents/routines/store";
import type { SharedRunDeps } from "@/lib/agents/runtime/job";
import type { RunDeps } from "@/lib/agents/runtime/run";
import { postToUserDm } from "@/lib/agents/slack/dm";
import { slackDmDelivery } from "@/lib/agents/slack/dm-wiring";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import type { AgentThread } from "@/lib/agents/threads/types";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { toMcpOrganization } from "@/lib/mcp/auth";
import { getDb } from "@/lib/platform/db/client";
import { getUserMemberships } from "@/lib/platform/organizations";
import { getProjectById, listProjectsForOrganizations } from "@/lib/platform/projects/queries";
import type { UserAgentActionDeps } from "./actions";
import { WorkedOrganization } from "./billing";
import {
  type UserAgentIdentity,
  type UserAgentMembership,
  userAgentName,
  withinReach,
} from "./identity";
import { userAgentSystemPrompt } from "./prompt";
import { buildUserAgentToolset } from "./toolset";

const RUN_DONE_ELSEWHERE =
  "The run finished. It reached more than this workspace's organization: read its result from your coding agent.";

/** The User Agent's actions on the database, for MCP and Slack. */
export function userAgentActionDeps(): UserAgentActionDeps {
  return {
    store: createDrizzleThreadStore(getDb()),
    enabledMemberships: (caller) => withAgentsOn(caller.memberships, caller.externalUserId),
    homeProject: async (organizationIds) => {
      const [home] = await listProjectsForOrganizations(organizationIds);
      return home ? { projectId: home.id, organizationId: home.organizationId } : null;
    },
    scheduleRun: (projectId) => scheduleProjectDrain(projectId),
  };
}

/**
 * The deps of a User Agent's run: its user's identity, read from the edition's memberships (the
 * run is a job, with no session), its toolset, its prompt, and its billing to the organization
 * it worked on.
 */
export async function userAgentRunDeps(
  thread: AgentThread,
  shared: SharedRunDeps,
  defaultBudgetUsd: number,
  options: { routineRun: boolean },
): Promise<RunDeps> {
  const identity = await userAgentIdentity(thread, shared);
  const worked = new WorkedOrganization({ organizationId: thread.organizationId });
  const db = getDb();
  return {
    ...shared,
    systemPrompt: (memory: string) => userAgentSystemPrompt(memory, reachOf(thread, identity)),
    billing: () => worked.billing(),
    onFinish: async (runThread, outcome) => {
      await shared.onFinish?.(runThread, outcome);
      await deliverToSlack(runThread, outcome, options.routineRun);
    },
    toolset: (runThread) =>
      buildUserAgentToolset({
        thread: runThread,
        identity,
        threads: shared.store,
        routines: {
          store: createDrizzleRoutineStore(db),
          audit: createDrizzleAuditStore(db),
          defaultBudgetUsd,
          now: () => new Date(),
        },
        requests: requestDeps(db),
        projectOwner: async (projectId) => {
          const project = await getProjectById(projectId);
          return project ? { organizationId: project.organizationId } : null;
        },
        worked,
      }),
  };
}

/** The user's memberships with the agents on, as their agent reaches them. */
export async function userAgentMemberships(userId: string): Promise<UserAgentMembership[]> {
  const memberships = (await getUserMemberships(userId)).flatMap((membership) => {
    const organization = toMcpOrganization(membership.organization);
    return organization
      ? [{ organizationId: organization.id, role: membership.role, organization }]
      : [];
  });
  return withAgentsOn(memberships, userId);
}

/**
 * A run's answer in the user's Slack DM (D17): the answer of a thread the DM continues, and the
 * result of the user's routine. A thread from MCP stays there.
 */
async function deliverToSlack(
  thread: AgentThread,
  outcome: { answer: string | null; error?: string },
  routineRun: boolean,
): Promise<void> {
  if (!thread.userId) return;
  const delivery = slackDmDelivery();
  const dm = await delivery.dms.get(thread.userId);
  if (!dm || !(routineRun || dm.threadId === thread.id)) return;
  // A run that reached other organizations than the DM's says only that it finished there.
  const text =
    thread.reachOrganizationId !== dm.organizationId
      ? RUN_DONE_ELSEWHERE
      : (outcome.answer ?? `I could not finish: ${outcome.error ?? "the run stopped."}`);
  await postToUserDm(thread.userId, routineRun ? `${thread.title}\n${text}` : text, delivery);
}

async function userAgentIdentity(
  thread: AgentThread,
  shared: SharedRunDeps,
): Promise<UserAgentIdentity> {
  const userId = thread.userId ?? "";
  const person = (await shared.store.listMessages(thread.id)).findLast(
    (message) => message.author === "human" && message.authorName,
  )?.authorName;
  return {
    userId,
    externalUserId: userId,
    name: userAgentName(person ?? "A member"),
    // A Slack DM's thread reaches the organization of that workspace only (its answer goes there).
    memberships: withinReach(await userAgentMemberships(userId), thread),
  };
}

/** The organization a thread's run is limited to, for its prompt; none for a full reach. */
function reachOf(thread: AgentThread, identity: UserAgentIdentity): { slug: string } | undefined {
  if (!thread.reachOrganizationId) return undefined;
  const [membership] = identity.memberships;
  return { slug: membership?.organization.slug ?? "of this workspace" };
}

/** The memberships whose organization has the agents on for this person. */
async function withAgentsOn(
  memberships: readonly UserAgentMembership[],
  actor: string,
): Promise<UserAgentMembership[]> {
  const on = await Promise.all(
    memberships.map((membership) =>
      agentsEnabled({ organizationId: membership.organizationId, actor }).catch(() => false),
    ),
  );
  return memberships.filter((_, index) => on[index]);
}
