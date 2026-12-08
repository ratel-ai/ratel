import { z } from "zod";
import { type CardChannelDeps, readCardChannel, setCardChannel } from "@/lib/agents/slack/actions";
import { cardChannelDeps } from "@/lib/agents/slack/channel-wiring";
import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import { callerRole } from "@/lib/mcp/operations/monitoring/deps";
import { projectScoped } from "@/lib/mcp/operations/params";
import {
  agentRefusal,
  defaultProjectAgentDeps,
  mcpAgentAccess,
} from "@/lib/mcp/operations/project-agent";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";

/**
 * The Slack channel of the project's cards over MCP (D25): read it, and set or clear it as an
 * organization admin. The same actions as the Notifications settings page.
 */

export interface AgentSlackOperationDeps {
  enabled: AgentAccessDeps["enabled"];
  channelDeps(access: AgentAccessDeps, isAdmin: CardChannelDeps["isAdmin"]): CardChannelDeps;
}

export const defaultAgentSlackDeps: AgentSlackOperationDeps = {
  enabled: defaultProjectAgentDeps.enabled,
  channelDeps: cardChannelDeps,
};

export function agentSlackOperations(
  deps: AgentSlackOperationDeps = defaultAgentSlackDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "get_agent_slack_channel",
      domain: "observability",
      title: "Read the Slack channel of the cards",
      description:
        "The one Slack channel where the project agent posts each new Needs you card, with buttons to accept, reject, skip, defer or ack it. Null when the cards stay in the console.",
      keywords: ["slack", "card channel", "channel"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const read = await readCardChannel(
          { projectId: ctx.projectId },
          deps.channelDeps(mcpAgentAccess(ctx, deps.enabled), async () => false),
        );
        if (!read.ok) throw agentRefusal(read.error);
        return {
          data: { channel: read.channel },
          ...(read.channel
            ? {}
            : { hint: "Set one with set_agent_slack_channel; list_slack_channels lists them." }),
        };
      },
    }),
    defineOperation({
      id: "set_agent_slack_channel",
      domain: "writes",
      title: "Set the Slack channel of the cards",
      description:
        "Choose the one Slack channel where the project agent posts each new card, or clear it with channelId null. Organization admins only. The app must be able to post there: a private channel needs /invite first.",
      keywords: ["slack", "card channel", "channel", "post cards to slack"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        channelId: z
          .string()
          .nullable()
          .describe("A channel id from list_slack_channels, like C0123ABCD; null to clear."),
      }),
      async execute(ctx, params) {
        const set = await setCardChannel(
          { projectId: ctx.projectId, channelId: params.channelId },
          deps.channelDeps(
            mcpAgentAccess(ctx, deps.enabled),
            // An organization admin, or the Project Agent applying an accepted card; never a
            // project key (ADR-0021): any member can make one.
            async () => ctx.auth.kind === "project-agent" || callerRole(ctx) === "admin",
          ),
        );
        if (!set.ok) throw agentRefusal(set.error);
        return { data: { channel: set.channel } };
      },
    }),
  ];
}
