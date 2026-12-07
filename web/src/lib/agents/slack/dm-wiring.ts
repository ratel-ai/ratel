import { agentsEnabled } from "@/lib/agents/gate";
import { sendUserAgentMessage } from "@/lib/agents/user-agent/actions";
import { userAgentActionDeps, userAgentMemberships } from "@/lib/agents/user-agent/wiring";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { slackSigningSecretOf } from "@/lib/views/slack/app";
import { postToChannel } from "@/lib/views/slack/channels";
import { slackActor } from "@/lib/views/slack/link";
import { verifySlackRequest } from "@/lib/views/slack/signature";
import { findSlackUserLink, organizationsOfTeam } from "@/lib/views/slack/store";
import { slackWorkspace } from "@/lib/views/slack/workspace";
import type { SlackDmDeps } from "./dm";
import { createDrizzleUserSlackDmStore } from "./dm-store";

const logger = getLogger("agents/slack");

/** What posts in a user's DM: their DM row and the bot of its organization. */
export function slackDmDelivery(): Pick<SlackDmDeps, "dms" | "post" | "log"> {
  const workspace = slackWorkspace();
  return {
    dms: createDrizzleUserSlackDmStore(getDb()),
    post: (target, message) => postToChannel(target, message, workspace),
    log: (fields, event) => logger.warn(fields, event),
  };
}

/** The events endpoint on the database, Slack and the flag. */
export function slackDmDeps(later: SlackDmDeps["later"]): SlackDmDeps {
  return {
    ...slackDmDelivery(),
    verify: (body, headers) =>
      verifySlackRequest(body, headers, {
        organizationsOfTeam: (teamId) => organizationsOfTeam(teamId),
        signingSecret: (organizationId) => slackSigningSecretOf(organizationId),
        now: () => new Date(),
      }),
    enabled: (organizationId) => agentsEnabled({ organizationId }),
    actor: (who) => slackActor(who, { find: (key) => findSlackUserLink(key) }),
    memberships: (userId) => userAgentMemberships(userId),
    send: (input, caller) => sendUserAgentMessage(input, caller, userAgentActionDeps()),
    later,
  };
}
