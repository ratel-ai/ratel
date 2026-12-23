import { getConfig } from "@/config";
import { composition } from "@/lib/composition/ports";
import type { SlackAppCredentials, SlackAppPort } from "@/lib/contracts/slack-app";
import { readSlackApp, readSlackSigningSecret, savedClientId } from "@/lib/views/slack/store";
import type { SlackAppStatus } from "@/lib/views/slack/types";

/**
 * Post, post in public channels it was not invited to, list public and private channels, and read
 * the DMs to the bot, which the User Agent answers (D17).
 */
export const SLACK_BOT_SCOPES = [
  "chat:write",
  "chat:write.public",
  "channels:read",
  "groups:read",
  "im:history",
] as const;

/**
 * Optional: find a person by email (`users.lookupByEmail` needs `users:read.email`, which Slack
 * adds with `users:read`) to send them a direct message. `chat.postMessage` to a user id needs only
 * `chat:write`, so no `im:write`. The consent asks for them; an install without them still connects,
 * with no direct messages.
 */
export const SLACK_DM_SCOPES = ["users:read", "users:read.email"] as const;

/**
 * Optional: upload a file (`files:write`: `files.getUploadURLExternal`,
 * `files.completeUploadExternal`), the chart of an alert, and join a public channel to share it
 * there (`channels:join`): a file needs the app in the channel, where `chat:write.public` posts a
 * text without it. An install without them still connects: its alerts go as text only.
 */
export const SLACK_FILE_SCOPES = ["files:write", "channels:join"] as const;

/** What the consent and the manifest ask for: the required scopes, then the optional ones. */
export const SLACK_REQUESTED_SCOPES: readonly string[] = [
  ...SLACK_BOT_SCOPES,
  ...SLACK_DM_SCOPES,
  ...SLACK_FILE_SCOPES,
];

/** Sign in with Slack: a person proves which Slack user they are, to link them to Ratel. */
export const SLACK_USER_SCOPES = ["openid"] as const;

const CALLBACK_PATH = "/api/integrations/slack/callback";
const LINK_CALLBACK_PATH = "/api/integrations/slack/link/callback";
const LINK_START_PATH = "/api/integrations/slack/link/start";
const INTERACTIONS_PATH = "/api/integrations/slack/interactions";
const EVENTS_PATH = "/api/integrations/slack/events";
const CREATE_APP_URL = "https://api.slack.com/apps";
/** Slack's limit of an app's name. */
const MAX_APP_NAME = 35;

/** The app to install for an organization: the edition's where it supplies one, else the saved one. */
export async function slackAppOf(
  organizationId: string,
  port: SlackAppPort | undefined = composition.slackApp,
): Promise<SlackAppCredentials | null> {
  return port ? port.credentials(organizationId) : readSlackApp(organizationId);
}

/** The signing secret of the same app: the edition's, else the saved one. Never log the answer. */
export async function slackSigningSecretOf(
  organizationId: string,
  port: SlackAppPort | undefined = composition.slackApp,
): Promise<string | null> {
  return port ? port.signingSecret(organizationId) : readSlackSigningSecret(organizationId);
}

export async function slackAppStatus(
  organizationId: string,
  port: SlackAppPort | undefined = composition.slackApp,
): Promise<SlackAppStatus> {
  if (port)
    return { kind: "edition", available: (await port.credentials(organizationId)) !== null };
  return { kind: "organization", clientId: await savedClientId(organizationId) };
}

/** This deployment's origin: `APP_PUBLIC_URL`, else `BASE_URL`, which is what a self-hoster sets. */
export function deploymentOrigin(): string {
  const { publicUrl, baseUrl } = getConfig().app;
  return (publicUrl || baseUrl).replace(/\/+$/, "");
}

export function slackRedirectUrl(origin: string = deploymentOrigin()): string {
  return `${origin}${CALLBACK_PATH}`;
}

/** Where Sign in with Slack comes back to. */
export function slackLinkRedirectUrl(origin: string = deploymentOrigin()): string {
  return `${origin}${LINK_CALLBACK_PATH}`;
}

/** Where Slack sends a button press. */
export function slackInteractionsUrl(origin: string = deploymentOrigin()): string {
  return `${origin}${INTERACTIONS_PATH}`;
}

/** Where Slack's Events API sends a DM to the bot. */
export function slackEventsUrl(origin: string = deploymentOrigin()): string {
  return `${origin}${EVENTS_PATH}`;
}

/** The link in the connect prompt: it names the organization, never a Slack user. */
export function slackLinkStartUrl(organizationId: string, origin: string = deploymentOrigin()) {
  return `${origin}${LINK_START_PATH}?${new URLSearchParams({ organizationId })}`;
}

/**
 * Slack's create-app page, with everything filled in: the scopes, the install and Sign in with
 * Slack callbacks, the bot's DM, the card buttons, the DM events and the optional DM and file
 * scopes.
 */
export function slackManifestUrl(
  appName: string,
  { origin = deploymentOrigin() }: { origin?: string } = {},
): string {
  const name = appName.slice(0, MAX_APP_NAME);
  // Slack's optional scopes: an installer can decline the DM and file scopes and still install.
  const botScopes = {
    bot: [...SLACK_REQUESTED_SCOPES],
    bot_optional: [...SLACK_DM_SCOPES, ...SLACK_FILE_SCOPES],
  };
  const manifest = {
    display_information: { name },
    features: {
      bot_user: { display_name: name, always_online: false },
      // People write to their own agent in the bot's DM.
      app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
    },
    oauth_config: {
      redirect_urls: [slackRedirectUrl(origin), slackLinkRedirectUrl(origin)],
      scopes: { ...botScopes, user: SLACK_USER_SCOPES },
    },
    settings: {
      interactivity: { is_enabled: true, request_url: slackInteractionsUrl(origin) },
      event_subscriptions: { request_url: slackEventsUrl(origin), bot_events: ["message.im"] },
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  };
  const query = new URLSearchParams({ new_app: "1", manifest_json: JSON.stringify(manifest) });
  // Slack reads the manifest with `+` kept as a plus.
  return `${CREATE_APP_URL}?${query.toString().replaceAll("+", "%20")}`;
}

/** One setting of the Slack app: the page of the app's settings, what to set, the URLs to copy. */
export interface SlackAppSetting {
  where: string;
  what: string;
  urls: string[];
}

/**
 * The settings of an app that exists already, for the agents' buttons and DMs: what the manifest
 * of `slackManifestUrl` sets. With Socket Mode on, or a Request URL missing, Slack never sends a
 * press or a DM here, and nothing in Ratel's logs says so.
 */
export function slackAgentAppSetup(origin: string = deploymentOrigin()): SlackAppSetting[] {
  return [
    { where: "Socket Mode", what: "Off.", urls: [] },
    {
      where: "Interactivity & Shortcuts",
      what: "On, with this Request URL: the buttons of the agent's cards.",
      urls: [slackInteractionsUrl(origin)],
    },
    {
      where: "Event Subscriptions",
      what: "On, with this Request URL, and the bot event message.im: the DMs to the bot.",
      urls: [slackEventsUrl(origin)],
    },
    {
      where: "App Home",
      what: "Messages Tab on, and people may send messages from it.",
      urls: [],
    },
    {
      where: "OAuth & Permissions",
      what: `These redirect URLs, the bot scopes ${SLACK_BOT_SCOPES.join(", ")}, the optional bot scopes ${[...SLACK_DM_SCOPES, ...SLACK_FILE_SCOPES].join(", ")} and the user scope ${SLACK_USER_SCOPES.join(", ")}.`,
      urls: [slackRedirectUrl(origin), slackLinkRedirectUrl(origin)],
    },
    {
      where: "Basic Information",
      what: "Its Signing Secret, saved in Ratel: Ratel checks each press and DM with it.",
      urls: [],
    },
    {
      where: "Install App",
      what: "After a change of scopes or events, reinstall: Add to Slack again from Ratel.",
      urls: [],
    },
  ];
}

/** Slack's consent page. */
export function slackAuthorizeUrl(
  clientId: string,
  state: string,
  {
    slackUrl,
    redirectUrl,
    scopes,
  }: { slackUrl: string; redirectUrl: string; scopes: readonly string[] },
): string {
  const query = new URLSearchParams({
    client_id: clientId,
    scope: scopes.join(","),
    redirect_uri: redirectUrl,
    state,
  });
  return `${slackUrl.replace(/\/+$/, "")}/oauth/v2/authorize?${query}`;
}

/** Sign in with Slack, in the workspace the organization connected. */
export function slackSignInUrl(
  clientId: string,
  state: string,
  { slackUrl, redirectUrl, teamId }: { slackUrl: string; redirectUrl: string; teamId: string },
): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    scope: SLACK_USER_SCOPES.join(" "),
    redirect_uri: redirectUrl,
    state,
    team: teamId,
  });
  return `${slackUrl.replace(/\/+$/, "")}/openid/connect/authorize?${query}`;
}
