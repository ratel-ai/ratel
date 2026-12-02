/**
 * Who hears of the end of a build in Slack. `dm`: the Ratel user (their `externalId`) who chose it;
 * Ratel reads their email at send time and finds them in the workspace. `channel`: a channel id.
 */
export type BuildNotify = { kind: "dm"; userId: string } | { kind: "channel"; channelId: string };

/**
 * Why no end message was sent: `no_connection` (no Slack workspace, or a lost one), `no_scope`
 * (the install has no DM scopes: connect again), `not_found` (the person is not in the workspace),
 * `no_email` (Ratel knows no email of the person), `slack_error` (Slack refused the post).
 */
export type NotifyError = "no_connection" | "no_scope" | "not_found" | "no_email" | "slack_error";

/** What a person chooses: a DM to themselves, a channel, or nothing. */
export type NotifyChoice = { kind: "dm" } | { kind: "channel"; channelId: string } | null;

const CHANNEL_ID = /^[CG][A-Z0-9]{6,20}$/;

/**
 * The `notify` of a choice. A DM goes to the person who chose it (`userId`: their `externalId`),
 * so nobody chooses a DM for someone else; without a person (an API key) there is no DM.
 */
export function buildNotifyOf(
  choice: NotifyChoice,
  userId: string | null,
): { ok: true; notify: BuildNotify | null } | { ok: false; error: "no_person" | "bad_channel" } {
  if (choice === null) return { ok: true, notify: null };
  if (choice.kind === "dm") {
    return userId
      ? { ok: true, notify: { kind: "dm", userId } }
      : { ok: false, error: "no_person" };
  }
  return CHANNEL_ID.test(choice.channelId)
    ? { ok: true, notify: { kind: "channel", channelId: choice.channelId } }
    : { ok: false, error: "bad_channel" };
}

/**
 * What a reader of the build page sees of `notify`: whether the DM is theirs, never the id of the
 * person who gets it. A channel shows as itself.
 */
export type NotifyView =
  | { kind: "dm"; mine: boolean }
  | { kind: "channel"; channelId: string }
  | null;

export function notifyForReader(notify: BuildNotify | null, readerId: string): NotifyView {
  if (notify === null) return null;
  if (notify.kind === "dm") return { kind: "dm", mine: notify.userId === readerId };
  return notify;
}

/** A channel choice is one of the channels that the app lists for the organization. */
export function channelListed(
  choice: NotifyChoice,
  channels: ReadonlyArray<{ id: string }>,
): boolean {
  return choice?.kind !== "channel" || channels.some((channel) => channel.id === choice.channelId);
}
