import type { UserAgentCaller, UserAgentSendResult } from "@/lib/agents/user-agent/actions";
import type { UserAgentMembership } from "@/lib/agents/user-agent/identity";
import type { SlackMessage } from "@/lib/views/slack/channels";
import type { SlackActor } from "@/lib/views/slack/link";
import type { Verified } from "@/lib/views/slack/signature";
import { connectPrompt, escapeMrkdwn } from "./message";

/**
 * The User Agent in a Slack DM (D13, D17): the bot that posts the cards to channels answers its
 * DMs as the writer's own agent. The Events API sends each DM (`message.im`). Nothing in the
 * request is trusted before its signature matches; with the `agents` flag off for the
 * workspace's organizations, the endpoint refuses. A DM from a Slack user linked to a Ratel user
 * goes to that user's agent, in the thread the DM continues; an unlinked one gets the connect
 * prompt, and nothing runs. Slack waits three seconds, so the work runs after the answer
 * (`later`). The agent's answer, the results of the user's routines and the project agents'
 * notes are posted back in the DM (`postToUserDm`); their words are data, escaped.
 */

export type UserSlackDm = {
  userId: string;
  organizationId: string;
  teamId: string;
  slackUserId: string;
  channelId: string;
  threadId: string | null;
};

export interface UserSlackDmStore {
  get(userId: string): Promise<UserSlackDm | null>;
  save(dm: UserSlackDm): Promise<void>;
}

export type SlackTarget = { organizationId: string; teamId: string; channelId: string };

export interface SlackDmDeps {
  verify(body: string, headers: Headers): Promise<Verified>;
  /** The `agents` flag of an organization. */
  enabled(organizationId: string): Promise<boolean>;
  actor(who: { organizationId: string; teamId: string; slackUserId: string }): Promise<SlackActor>;
  dms: UserSlackDmStore;
  /** The user's memberships with the agents on: their agent's reach. */
  memberships(userId: string): Promise<UserAgentMembership[]>;
  /** `sendUserAgentMessage` on the database. */
  send(
    input: { text: string; threadId?: string },
    caller: UserAgentCaller,
  ): Promise<UserAgentSendResult>;
  post(target: SlackTarget, message: SlackMessage): Promise<{ ok: boolean }>;
  /** Runs work after the answer to Slack: next/server's `after` in the route. */
  later(work: () => Promise<void>): void;
  log(fields: Record<string, unknown>, event: string): void;
}

export type EventAnswer = { status: number; body?: Record<string, unknown> };

type DirectMessage = { teamId: string; slackUserId: string; channelId: string; text: string };

const OK: EventAnswer = { status: 200 };
const REFUSED: EventAnswer = { status: 401 };
const FORBIDDEN: EventAnswer = { status: 403 };
const MAX_TEXT = 8_000;
const NOT_ON_HERE =
  "Your agent is not on in this workspace's organization, or you are not a member of it any more.";

/** One request of the Events API. */
export async function handleSlackEvent(
  body: string,
  headers: Headers,
  deps: SlackDmDeps,
): Promise<EventAnswer> {
  const parsed = parseJson(body);
  if (!parsed) return { status: 400 };
  // Slack checks the Request URL with a challenge that names no workspace; the answer echoes it
  // and reads or runs nothing.
  if (parsed.type === "url_verification") {
    return typeof parsed.challenge === "string" && parsed.challenge.length <= 200
      ? { status: 200, body: { challenge: parsed.challenge } }
      : { status: 400 };
  }
  const verified = await deps.verify(body, headers);
  if (!verified.ok) return REFUSED;
  const on = await onFor(verified.organizationIds, deps);
  if (on.length === 0) return FORBIDDEN;
  // Slack retries an event it thinks we missed: the first delivery already did the work.
  if (headers.get("x-slack-retry-num")) return OK;
  const dm = directMessage(parsed, verified.teamId);
  if (!dm) return OK;

  deps.later(async () => {
    try {
      await answerDm(dm, on, deps);
    } catch (error) {
      deps.log({ error: error instanceof Error ? error.name : "unknown" }, "agent_slack_dm_failed");
    }
  });
  return OK;
}

/** Post a message in a user's DM with the bot, if they have one. Never throws. */
export async function postToUserDm(
  userId: string,
  text: string,
  deps: Pick<SlackDmDeps, "dms" | "post" | "log">,
): Promise<boolean> {
  try {
    const dm = await deps.dms.get(userId);
    if (!dm) return false;
    const posted = await deps.post(dm, { text: escapeMrkdwn(text) });
    return posted.ok;
  } catch (error) {
    deps.log(
      { error: error instanceof Error ? error.name : "unknown" },
      "agent_slack_dm_post_failed",
    );
    return false;
  }
}

async function answerDm(dm: DirectMessage, organizationIds: string[], deps: SlackDmDeps) {
  const linked = await linkedActor(dm, organizationIds, deps);
  if (!linked) return;
  const { actor, organizationId } = linked;
  const target = { organizationId, teamId: dm.teamId, channelId: dm.channelId };
  // The answer goes to this organization's workspace: the agent reaches this organization only.
  const memberships = (await deps.memberships(actor.userId)).filter(
    (membership) => membership.organizationId === organizationId,
  );
  if (memberships.length === 0) {
    await deps.post(target, { text: NOT_ON_HERE });
    return;
  }
  const caller: UserAgentCaller = {
    userId: actor.userId,
    externalUserId: actor.userId,
    name: actor.userName,
    memberships,
    reachOrganizationId: organizationId,
  };
  const known = await deps.dms.get(actor.userId);
  const threadId = known?.channelId === dm.channelId ? (known.threadId ?? undefined) : undefined;
  let sent = await deps.send({ text: dm.text, ...(threadId ? { threadId } : {}) }, caller);
  // The DM's thread is gone: the DM starts a new one.
  if (!sent.ok && threadId) sent = await deps.send({ text: dm.text }, caller);
  await deps.dms.save({
    userId: actor.userId,
    organizationId,
    teamId: dm.teamId,
    slackUserId: dm.slackUserId,
    channelId: dm.channelId,
    threadId: sent.ok ? sent.threadId : (known?.threadId ?? null),
  });
  if (!sent.ok) await deps.post(target, { text: escapeMrkdwn(sent.error) });
}

/** The Ratel user linked to the Slack user in one of the organizations, or the prompt is posted. */
async function linkedActor(dm: DirectMessage, organizationIds: string[], deps: SlackDmDeps) {
  let prompt: { text: string; url: string } | null = null;
  for (const organizationId of organizationIds) {
    const actor = await deps.actor({
      organizationId,
      teamId: dm.teamId,
      slackUserId: dm.slackUserId,
    });
    if (actor.linked) return { actor, organizationId };
    prompt ??= actor.prompt;
  }
  const [first] = organizationIds;
  if (prompt && first) {
    await deps.post(
      { organizationId: first, teamId: dm.teamId, channelId: dm.channelId },
      connectPrompt(prompt),
    );
  }
  return null;
}

async function onFor(organizationIds: string[], deps: SlackDmDeps): Promise<string[]> {
  const on = await Promise.all(organizationIds.map((id) => deps.enabled(id).catch(() => false)));
  return organizationIds.filter((_, index) => on[index]);
}

/** A person's DM to the bot; null for anything else (a bot's message, an edit, a channel). */
function directMessage(parsed: Record<string, unknown>, teamId: string): DirectMessage | null {
  if (parsed.type !== "event_callback") return null;
  const event = parsed.event;
  if (typeof event !== "object" || event === null) return null;
  const e = event as Record<string, unknown>;
  if (e.type !== "message" || e.channel_type !== "im") return null;
  if (e.bot_id !== undefined || e.subtype !== undefined) return null;
  const text = typeof e.text === "string" ? e.text.trim() : "";
  if (typeof e.user !== "string" || typeof e.channel !== "string" || !text) return null;
  return { teamId, slackUserId: e.user, channelId: e.channel, text: text.slice(0, MAX_TEXT) };
}

function parseJson(body: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(body) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
