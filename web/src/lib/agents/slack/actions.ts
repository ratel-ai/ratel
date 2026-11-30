import { type AgentAccessDeps, authorizeAgent } from "@/lib/agents/threads/actions";
import { type ChannelAccess, parseChannelId } from "@/lib/views/slack/channels";
import { slackErrorText } from "@/lib/views/slack/errors";
import type { CardChannel, SlackCardStore } from "./store";

/**
 * The one Slack channel of a project's cards (D25), on the console and on MCP. Every member reads
 * it; an organization admin sets or clears it. The app must be able to post there now: a channel
 * it cannot reach is refused with what to do.
 */

export interface CardChannelDeps extends AgentAccessDeps {
  isAdmin(): Promise<boolean>;
  store: Pick<SlackCardStore, "channel" | "setChannel" | "clearChannel">;
  /** Whether the organization's app can post to the channel now (`channelAccess`). */
  access(organizationId: string, channelId: string): Promise<ChannelAccess>;
}

export type CardChannelResult =
  | { ok: true; channel: CardChannel | null }
  | { ok: false; error: string };

const INVALID = {
  ok: false,
  error: "Use a Slack channel id, as list_slack_channels gives it.",
} as const;
const NOT_ADMIN = {
  ok: false,
  error: "Only an organization admin can choose the Slack channel of the cards.",
} as const;

export async function readCardChannel(
  raw: unknown,
  deps: CardChannelDeps,
): Promise<CardChannelResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  return { ok: true, channel: await deps.store.channel(access.subject.projectId) };
}

/** Set the channel, or clear it with `channelId: null`: the cards then stay in the console. */
export async function setCardChannel(
  raw: unknown,
  deps: CardChannelDeps,
): Promise<CardChannelResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  if (!(await deps.isAdmin())) return NOT_ADMIN;
  const { projectId, organizationId, actor } = access.subject;
  if (input.channelId === null) {
    await deps.store.clearChannel(projectId);
    return { ok: true, channel: null };
  }
  const channelId = parseChannelId(input.channelId);
  if (!channelId) return INVALID;
  const reach = await deps.access(organizationId, channelId);
  if (!reach.ok) return { ok: false, error: slackErrorText(reach.code) };
  const channel = { channelId, channelName: reach.name };
  await deps.store.setChannel({ projectId, organizationId, channel, actor });
  return { ok: true, channel };
}

function record(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}
