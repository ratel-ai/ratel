import {
  canDirectMessage,
  directMessageTarget,
  listChannels,
  type SlackChannel,
  type SlackWorkspaceDeps,
} from "@/lib/views/slack/channels";
import { notifyOptionsDeps } from "./wiring";

/**
 * What a person may choose for the Slack message at the end of a build. `dm`: `available` (the
 * workspace has them and the install has the DM scopes), `reconnect_needed` (no workspace, a lost
 * one, or an install without the DM scopes), `not_in_workspace` (Slack answers that no member of
 * the workspace has their email), `no_email` (Ratel knows no email of the person: the edition gives
 * none). `channels`: the channels the app lists.
 */
export type SlackNotifyOptions = {
  connected: boolean;
  dm: "available" | "reconnect_needed" | "not_in_workspace" | "no_email";
  channels: SlackChannel[];
};

export type NotifyOptionsDeps = {
  organizationOf(projectId: string): Promise<string | null>;
  /** The email of a Ratel user (`externalId`) of the organization, or null. */
  emailOf(organizationId: string, userId: string): Promise<string | null>;
  slack: SlackWorkspaceDeps;
};

/** The choices of a person (`userId`: their `externalId`) for the end message of a build. */
export async function slackNotifyOptions(
  projectId: string,
  userId: string,
  deps: NotifyOptionsDeps = notifyOptionsDeps(),
): Promise<SlackNotifyOptions> {
  const organizationId = await deps.organizationOf(projectId);
  const connection = organizationId ? await deps.slack.connection(organizationId) : null;
  if (!organizationId || !connection || connection.lost) {
    return { connected: false, dm: "reconnect_needed", channels: [] };
  }
  const [dm, listed] = await Promise.all([
    canDirectMessage(connection.scopes)
      ? dmOption(organizationId, userId, deps)
      : ("reconnect_needed" as const),
    listChannels(organizationId, deps.slack),
  ]);
  return { connected: true, dm, channels: listed.ok ? listed.channels : [] };
}

async function dmOption(
  organizationId: string,
  userId: string,
  deps: NotifyOptionsDeps,
): Promise<SlackNotifyOptions["dm"]> {
  const email = await deps.emailOf(organizationId, userId);
  // Ratel knows no email of the person (the edition gives none): not a Slack answer.
  if (!email) return "no_email";
  const target = await directMessageTarget(organizationId, email, deps.slack);
  if (target.ok) return "available";
  if (target.reason === "no_scope" || target.reason === "no_connection") return "reconnect_needed";
  return "not_in_workspace";
}
