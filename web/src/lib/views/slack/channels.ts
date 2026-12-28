import type { CallSlack, UploadSlackFile } from "@/lib/views/slack/api";
import { SLACK_DM_SCOPES, SLACK_FILE_SCOPES } from "@/lib/views/slack/app";
import { isLostConnection } from "@/lib/views/slack/errors";
import { botTokenOf, type SealedSlackConnection } from "@/lib/views/slack/store";

export interface SlackChannel {
  id: string;
  name: string;
  isPrivate: boolean;
}

/** One organization's workspace, as the app reaches it. */
export interface SlackWorkspaceDeps {
  connection(organizationId: string): Promise<SealedSlackConnection | null>;
  markLost(connection: SealedSlackConnection): Promise<void>;
  call: CallSlack;
  /** Posts a file's bytes to Slack's upload URL. Without it, no file goes out. */
  upload?: UploadSlackFile;
  /** The secret key; the configuration's by default. */
  key?: string;
}

export type ChannelList =
  /** `partial`: the workspace has more, or Slack stopped answering. */
  { ok: true; channels: SlackChannel[]; partial: boolean } | { ok: false; code: string };

export type ChannelAccess =
  | { ok: true; teamId: string; name: string }
  /** `name` when Slack shows the channel though the app cannot post to it. */
  | { ok: false; code: string; teamId?: string; name?: string };

/**
 * Who a direct message goes to: the Slack user of an email, or why not. `no_scope`: the install
 * did not grant the DM scopes (an older one has none stored): connect again. `not_found`: no member
 * of the workspace has that email. `no_connection`: no workspace, or a lost one. `slack_error`:
 * another answer of Slack (its code).
 */
export type DirectMessageTarget =
  | { ok: true; userId: string }
  | { ok: false; reason: "no_scope" | "not_found" | "no_connection" }
  | { ok: false; reason: "slack_error"; code: string };

const PAGE = 999;
const USER_ID = /^[UW][A-Z0-9]{6,20}$/;
const MAX_PAGES = 10;
const CHANNEL_ID = /^[CG][A-Z0-9]{6,20}$/;

/** A channel's id, as Slack writes it, or null. */
export function parseChannelId(raw: unknown): string | null {
  return typeof raw === "string" && CHANNEL_ID.test(raw.trim()) ? raw.trim() : null;
}

/** The public channels, and the private ones the app is in, by name. */
export async function listChannels(
  organizationId: string,
  deps: SlackWorkspaceDeps,
): Promise<ChannelList> {
  const channels: SlackChannel[] = [];
  let cursor = "";
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = await callWorkspace(organizationId, "conversations.list", deps, {
      types: "public_channel,private_channel",
      exclude_archived: "true",
      limit: String(PAGE),
      ...(cursor ? { cursor } : {}),
    });
    if (!answer.ok) {
      if (page === 0) return { ok: false, code: answer.code };
      return { ok: true, channels: byName(channels), partial: true };
    }
    for (const raw of Array.isArray(answer.data.channels) ? answer.data.channels : []) {
      const channel = channelOf(raw);
      if (channel) channels.push(channel);
    }
    cursor = nextCursor(answer.data);
    if (!cursor) return { ok: true, channels: byName(channels), partial: false };
  }
  return { ok: true, channels: byName(channels), partial: true };
}

/** Whether the app can post to a channel, without posting. */
export async function channelAccess(
  organizationId: string,
  channelId: string,
  deps: SlackWorkspaceDeps,
): Promise<ChannelAccess> {
  const answer = await callWorkspace(organizationId, "conversations.info", deps, {
    channel: channelId,
  });
  if (!answer.ok) return { ok: false, code: answer.code, teamId: answer.teamId };
  const { teamId } = answer;
  const channel = (answer.data.channel ?? {}) as Record<string, unknown>;
  const name = typeof channel.name === "string" ? channel.name : channelId;
  if (channel.is_archived === true) return { ok: false, code: "is_archived", teamId, name };
  // `chat:write.public` reaches a public channel of this workspace only.
  const open = channel.is_private !== true && channel.is_ext_shared !== true;
  if (!open && channel.is_member !== true)
    return { ok: false, code: "not_in_channel", teamId, name };
  return { ok: true, teamId, name };
}

/** A message as the app writes it: the text, and Block Kit blocks when it has them. */
export interface SlackMessage {
  /** The notification's text, and the whole message where blocks are not shown. */
  text: string;
  blocks?: readonly unknown[];
}

type ChannelTarget = { organizationId: string; teamId: string; channelId: string };

/** Posts as the app. `ts` names the message, for an update. */
export async function postToChannel(
  { organizationId, teamId, channelId }: ChannelTarget,
  message: SlackMessage,
  deps: SlackWorkspaceDeps,
): Promise<{ ok: true; ts: string | null } | { ok: false; code: string }> {
  const answer = await callWorkspace(
    organizationId,
    "chat.postMessage",
    deps,
    { channel: channelId, unfurl_links: "false", ...messageParams(message) },
    teamId,
  );
  if (!answer.ok) return { ok: false, code: answer.code };
  return { ok: true, ts: typeof answer.data.ts === "string" ? answer.data.ts : null };
}

/** A file to share in a channel: a PNG. */
export interface SlackFile {
  filename: string;
  bytes: Uint8Array;
  title: string;
  /** What a screen reader says of the image. */
  altText: string;
}

const FILE_ID = /^F[A-Z0-9]{6,20}$/;
const [FILES_WRITE, CHANNELS_JOIN] = SLACK_FILE_SCOPES;

/**
 * Shares a file in a channel as the app, by Slack's upload flow: the app in the channel first (it
 * joins a public one it is not in, with `channels:join`), an upload URL
 * (`files.getUploadURLExternal`), the bytes to it, then the share (`files.completeUploadExternal`
 * with `channel_id`). `missing_scope`: the install did not grant `files:write` (an older one has
 * none stored), and nobody is called. `not_in_channel`: a private channel the app is not in, or a
 * public one without `channels:join`; nothing is uploaded.
 */
export async function uploadToChannel(
  target: ChannelTarget,
  file: SlackFile,
  deps: SlackWorkspaceDeps,
): Promise<{ ok: true } | { ok: false; code: string }> {
  const { organizationId, teamId, channelId } = target;
  const connection = await deps.connection(organizationId);
  if (!connection || connection.lost) return { ok: false, code: "not_connected" };
  if (!canUploadFiles(connection.scopes)) return { ok: false, code: "missing_scope" };
  if (!deps.upload) return { ok: false, code: "unreachable" };
  const member = await inChannel(target, connection.scopes, deps);
  if (!member.ok) return member;
  const upload = await callWorkspace(
    organizationId,
    "files.getUploadURLExternal",
    deps,
    { filename: file.filename, length: String(file.bytes.byteLength), alt_txt: file.altText },
    teamId,
  );
  if (!upload.ok) return { ok: false, code: upload.code };
  const { upload_url: uploadUrl, file_id: fileId } = upload.data;
  if (typeof uploadUrl !== "string" || typeof fileId !== "string" || !FILE_ID.test(fileId))
    return { ok: false, code: "bad_answer" };
  const sent = await deps.upload(uploadUrl, file.bytes);
  if (!sent.ok) return sent;
  const shared = await callWorkspace(
    organizationId,
    "files.completeUploadExternal",
    deps,
    { files: JSON.stringify([{ id: fileId, title: file.title }]), channel_id: channelId },
    teamId,
  );
  return shared.ok ? { ok: true } : { ok: false, code: shared.code };
}

/** Whether these granted scopes let the app upload a file. */
export function canUploadFiles(scopes: readonly string[] | null): boolean {
  return scopes !== null && scopes.includes(FILES_WRITE);
}

/** The app is in the channel, or joins it: a public one, with `channels:join`. */
async function inChannel(
  { organizationId, teamId, channelId }: ChannelTarget,
  scopes: readonly string[] | null,
  deps: SlackWorkspaceDeps,
): Promise<{ ok: true } | { ok: false; code: string }> {
  const info = await callWorkspace(
    organizationId,
    "conversations.info",
    deps,
    { channel: channelId },
    teamId,
  );
  if (!info.ok) return { ok: false, code: info.code };
  const channel = (info.data.channel ?? {}) as Record<string, unknown>;
  if (channel.is_member === true) return { ok: true };
  if (channel.is_private === true || !scopes?.includes(CHANNELS_JOIN))
    return { ok: false, code: "not_in_channel" };
  const joined = await callWorkspace(
    organizationId,
    "conversations.join",
    deps,
    { channel: channelId },
    teamId,
  );
  return joined.ok ? { ok: true } : { ok: false, code: joined.code };
}

/** Posts as the app in the thread of a message (`threadTs`). `ts` names the reply. */
export async function replyInThread(
  { organizationId, teamId, channelId, threadTs }: ChannelTarget & { threadTs: string },
  message: SlackMessage,
  deps: SlackWorkspaceDeps,
): Promise<{ ok: true; ts: string | null } | { ok: false; code: string }> {
  const answer = await callWorkspace(
    organizationId,
    "chat.postMessage",
    deps,
    { channel: channelId, thread_ts: threadTs, unfurl_links: "false", ...messageParams(message) },
    teamId,
  );
  if (!answer.ok) return { ok: false, code: answer.code };
  return { ok: true, ts: typeof answer.data.ts === "string" ? answer.data.ts : null };
}

/** Changes a message the app posted, in place. */
export async function updateMessage(
  { organizationId, teamId, channelId, ts }: ChannelTarget & { ts: string },
  message: SlackMessage,
  deps: SlackWorkspaceDeps,
): Promise<{ ok: true } | { ok: false; code: string }> {
  const answer = await callWorkspace(
    organizationId,
    "chat.update",
    deps,
    { channel: channelId, ts, ...messageParams(message) },
    teamId,
  );
  return answer.ok ? { ok: true } : { ok: false, code: answer.code };
}

/**
 * The Slack user that a direct message to this email reaches. The email goes to Slack only: it is
 * never in the answer, an error or a log.
 */
export async function directMessageTarget(
  organizationId: string,
  email: string,
  deps: SlackWorkspaceDeps,
): Promise<DirectMessageTarget> {
  const connection = await deps.connection(organizationId);
  if (!connection || connection.lost) return { ok: false, reason: "no_connection" };
  if (!canDirectMessage(connection.scopes)) return { ok: false, reason: "no_scope" };
  const answer = await callWorkspace(organizationId, "users.lookupByEmail", deps, { email });
  if (!answer.ok) {
    if (answer.code === "users_not_found") return { ok: false, reason: "not_found" };
    if (answer.code === "missing_scope") return { ok: false, reason: "no_scope" };
    if (answer.code === "not_connected" || isLostConnection(answer.code)) {
      return { ok: false, reason: "no_connection" };
    }
    return { ok: false, reason: "slack_error", code: answer.code };
  }
  const { id, deleted, is_bot } = (answer.data.user ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || !USER_ID.test(id) || deleted === true || is_bot === true) {
    return { ok: false, reason: "not_found" };
  }
  return { ok: true, userId: id };
}

/** Whether these granted scopes let the app find a person and message them. */
export function canDirectMessage(scopes: readonly string[] | null): boolean {
  return scopes !== null && SLACK_DM_SCOPES.every((scope) => scopes.includes(scope));
}

/** Posts as the app to a person: their direct message with the app (its Messages tab). */
export async function postToUser(
  { organizationId, teamId, userId }: { organizationId: string; teamId: string; userId: string },
  message: { text: string },
  deps: SlackWorkspaceDeps,
): Promise<{ ok: true } | { ok: false; code: string }> {
  if (!USER_ID.test(userId)) return { ok: false, code: "bad_user" };
  const answer = await callWorkspace(
    organizationId,
    "chat.postMessage",
    deps,
    { channel: userId, text: message.text, unfurl_links: "false" },
    teamId,
  );
  return answer.ok ? { ok: true } : { ok: false, code: answer.code };
}

/** Opens a modal for the person who pressed a button, with the press's `trigger_id`. */
export async function openView(
  { organizationId, teamId }: { organizationId: string; teamId: string },
  triggerId: string,
  view: Record<string, unknown>,
  deps: SlackWorkspaceDeps,
): Promise<{ ok: true } | { ok: false; code: string }> {
  const answer = await callWorkspace(
    organizationId,
    "views.open",
    deps,
    { trigger_id: triggerId, view: JSON.stringify(view) },
    teamId,
  );
  return answer.ok ? { ok: true } : { ok: false, code: answer.code };
}

function messageParams(message: SlackMessage): Record<string, string> {
  return {
    text: message.text,
    ...(message.blocks ? { blocks: JSON.stringify(message.blocks) } : {}),
  };
}

/** Asks Slack to end the token, at best. */
export async function revokeToken(organizationId: string, deps: SlackWorkspaceDeps): Promise<void> {
  await callWorkspace(organizationId, "auth.revoke", deps, {});
}

type WorkspaceAnswer =
  | { ok: true; data: Record<string, unknown>; teamId: string }
  | { ok: false; code: string; teamId?: string };

/**
 * One call with the organization's bot token. A refusal of the token marks the connection as lost.
 * With `teamId`, only that workspace is called.
 */
async function callWorkspace(
  organizationId: string,
  method: string,
  deps: SlackWorkspaceDeps,
  params: Record<string, string>,
  teamId?: string,
): Promise<WorkspaceAnswer> {
  const connection = await deps.connection(organizationId);
  if (!connection) return { ok: false, code: "not_connected" };
  if (teamId !== undefined && connection.teamId !== teamId)
    return { ok: false, code: "other_workspace" };
  let token: string;
  try {
    token = botTokenOf(connection, deps.key);
  } catch {
    // Another RATEL_SECRET_KEY: only a new install can help.
    return { ok: false, code: "invalid_auth" };
  }
  const answer = await deps.call({ method, params, auth: { token } });
  if (!answer.ok && isLostConnection(answer.code)) await deps.markLost(connection);
  return { ...answer, teamId: connection.teamId };
}

function channelOf(raw: unknown): SlackChannel | null {
  const { id, name, is_private } = (raw ?? {}) as Record<string, unknown>;
  if (!parseChannelId(id) || typeof name !== "string") return null;
  return { id: id as string, name, isPrivate: is_private === true };
}

function nextCursor(data: Record<string, unknown>): string {
  const metadata = (data.response_metadata ?? {}) as { next_cursor?: unknown };
  return typeof metadata.next_cursor === "string" ? metadata.next_cursor : "";
}

function byName(channels: SlackChannel[]): SlackChannel[] {
  return channels.sort((a, b) => a.name.localeCompare(b.name));
}
