import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import { getDb } from "@/lib/platform/db/client";
import { channelAccess } from "@/lib/views/slack/channels";
import { slackWorkspace } from "@/lib/views/slack/workspace";
import type { CardChannelDeps } from "./actions";
import { createDrizzleSlackCardStore } from "./store";

/** The card channel's actions on the database and the organization's Slack. */
export function cardChannelDeps(
  access: AgentAccessDeps,
  isAdmin: CardChannelDeps["isAdmin"],
): CardChannelDeps {
  return {
    ...access,
    isAdmin,
    store: createDrizzleSlackCardStore(getDb()),
    access: (organizationId, channelId) =>
      channelAccess(organizationId, channelId, slackWorkspace()),
  };
}
