import { getConfig } from "@/config";
import { composition } from "@/lib/composition/ports";
import type { SlackAppCredentials, SlackAppPort } from "@/lib/contracts/slack-app";
import { readSlackApp, readSlackSigningSecret, savedClientId } from "@/lib/views/slack/store";
import type { SlackAppStatus } from "@/lib/views/slack/types";

/** Post, post in public channels it was not invited to, and list public and private channels. */
export const SLACK_BOT_SCOPES = [
  "chat:write",
  "chat:write.public",
  "channels:read",
  "groups:read",
] as const;

/**
 * Optional: find a person by email (`users.lookupByEmail` needs `users:read.email`, which Slack
 * adds with `users:read`) to send them a direct message. `chat.postMessage` to a user id needs only
 * `chat:write`, so no `im:write`. The consent asks for them; an install without them still connects,
 * with no direct messages.
 */
export const SLACK_DM_SCOPES = ["users:read", "users:read.email"] as const;

/** With the agents on: also the DMs to the bot, which the User Agent answers (D17). */
export const SLACK_AGENT_BOT_SCOPES = [...SLACK_BOT_SCOPES, "im:history"] as const;

/** The bot scopes an install needs: the alerts' alone while the agents are off. */
export function slackBotScopes(agents: boolean): readonly string[] {
  return agents ? SLACK_AGENT_BOT_SCOPES : SLACK_BOT_SCOPES;
}

/**
 * What the consent and the manifest ask for: the required scopes (`slackBotScopes`), then the
 * optional DM ones only when direct messages are on (`githubRepositories` for the organization).
 * An organization that connects Slack only for alerts gives no access to its workspace's emails.
 */
export function requestedScopes({
  agents,
  directMessages,
}: {
  agents: boolean;
  directMessages: boolean;
}): readonly string[] {
  return directMessages
    ? [...slackBotScopes(agents), ...SLACK_DM_SCOPES]
    : [...slackBotScopes(agents)];
}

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
 * Slack's create-app page, with everything filled in. With the agents off it is the alert app:
 * the four bot scopes and the install callback. With them on, also the bot's DM, Sign in with
 * Slack, the card buttons and the DM events. With direct messages on, also the optional DM scopes.
 */
export function slackManifestUrl(
  appName: string,
  {
    agents,
    directMessages = false,
    origin = deploymentOrigin(),
  }: { agents: boolean; directMessages?: boolean; origin?: string },
): string {
  const name = appName.slice(0, MAX_APP_NAME);
  const bot = requestedScopes({ agents, directMessages });
  // Slack's optional scopes: an installer can decline the DM scopes and still install.
  const botScopes = directMessages ? { bot, bot_optional: [...SLACK_DM_SCOPES] } : { bot };
  const settings = {
    org_deploy_enabled: false,
    socket_mode_enabled: false,
    token_rotation_enabled: false,
  };
  const manifest = agents
    ? {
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
          ...settings,
        },
      }
    : {
        display_information: { name },
        features: { bot_user: { display_name: name, always_online: false } },
        oauth_config: { redirect_urls: [slackRedirectUrl(origin)], scopes: botScopes },
        settings,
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
      what: `These redirect URLs, the bot scopes ${SLACK_AGENT_BOT_SCOPES.join(", ")} and the user scope ${SLACK_USER_SCOPES.join(", ")}.`,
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
