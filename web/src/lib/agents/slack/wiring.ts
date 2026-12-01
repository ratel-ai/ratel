import { actOnAgentCard } from "@/lib/agents/cards/actions";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { cardActionDeps } from "@/lib/agents/cards/wiring";
import { agentsEnabled } from "@/lib/agents/gate";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { organizationOnHold, projectOnHold } from "@/lib/platform/org-hold/state";
import { getUserMemberships } from "@/lib/platform/organizations";
import { getProjectById } from "@/lib/platform/projects/queries";
import { slackSigningSecretOf } from "@/lib/views/slack/app";
import { openView } from "@/lib/views/slack/channels";
import { slackActor } from "@/lib/views/slack/link";
import { verifySlackRequest } from "@/lib/views/slack/signature";
import { findSlackUserLink, organizationsOfTeam } from "@/lib/views/slack/store";
import { slackWorkspace } from "@/lib/views/slack/workspace";
import type { InteractionDeps } from "./interactions";
import { isSlackResponseUrl } from "./interactions";

const logger = getLogger("agents/slack");
const RESPOND_TIMEOUT_MS = 5_000;

/** The interactivity endpoint on the database, Slack and the flag. */
export function slackInteractionDeps(later: InteractionDeps["later"]): InteractionDeps {
  const workspace = slackWorkspace();
  return {
    verify: (body, headers) =>
      verifySlackRequest(body, headers, {
        organizationsOfTeam: (teamId) => organizationsOfTeam(teamId),
        signingSecret: (organizationId) => slackSigningSecretOf(organizationId),
        now: () => new Date(),
      }),
    project: async (projectId) => {
      const project = await getProjectById(projectId);
      return project ? { id: project.id, organizationId: project.organizationId } : null;
    },
    enabled: (subject) => agentsEnabled(subject).catch(() => false),
    actor: (who) => slackActor(who, { find: (key) => findSlackUserLink(key) }),
    getCard: (projectId, cardId) => createDrizzleCardStore(getDb()).getCard(projectId, cardId),
    memberRole: async (organizationId, userId) =>
      (await getUserMemberships(userId)).find((entry) => entry.organization.id === organizationId)
        ?.role ?? null,
    onHold: async (project) =>
      (await organizationOnHold(project.organizationId)) || (await projectOnHold(project)),
    act: (input, access, approver) =>
      actOnAgentCard(input, cardActionDeps(access, "slack", approver)),
    openModal: (target, triggerId, view) => openView(target, triggerId, view, workspace),
    respond: async (url, message) => {
      if (!isSlackResponseUrl(url)) return { ok: false, code: "bad_response_url" };
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...message, replace_original: false }),
          redirect: "error",
          signal: AbortSignal.timeout(RESPOND_TIMEOUT_MS),
        });
        return response.ok ? { ok: true } : { ok: false, code: `http_${response.status}` };
      } catch (error) {
        const timedOut =
          error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
        return { ok: false, code: timedOut ? "timeout" : "unreachable" };
      }
    },
    later,
    log: (fields, event) => logger.warn(fields, event),
  };
}
