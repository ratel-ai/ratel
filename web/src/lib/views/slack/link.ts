import { parseProjectUuid } from "@/lib/console/scope/cookie";
import type { Session } from "@/lib/contracts/session";
import type { SlackAppCredentials } from "@/lib/contracts/slack-app";
import { SecretBoxError } from "@/lib/platform/secret-box";
import { membershipIn } from "@/lib/platform/session";
import type { CallSlack } from "@/lib/views/slack/api";
import { slackLinkStartUrl, slackSignInUrl } from "@/lib/views/slack/app";
import { makeLinkState, readLinkState } from "@/lib/views/slack/state";
import type { SlackUserLink } from "@/lib/views/slack/store";
import type { SlackConnection } from "@/lib/views/slack/types";

/**
 * Who pressed a button in Slack. A Slack user is linked to a Ratel user when the person, signed in
 * to Ratel, also signs in with Slack (OpenID Connect) and so proves that they are that Slack user.
 * A link that someone forwards proves nothing: the Slack user comes from Slack's answer, never
 * from the link. The prompt in Slack names the organization only.
 */

export interface LinkDeps {
  getSession(): Promise<Session | null>;
  /** An admin support session may look but not change. */
  isRestricted(): Promise<boolean>;
  /** The `agents` flag for this organization and person: off, the link does not exist. */
  enabled(subject: { organizationId: string; actor: string }): Promise<boolean>;
  connection(organizationId: string): Promise<SlackConnection | null>;
  app(organizationId: string): Promise<SlackAppCredentials | null>;
  call: CallSlack;
  save(link: SlackUserLink): Promise<void>;
  observe(fields: { organization_id: string; actor: string; outcome: LinkNotice }): Promise<void>;
  redirectUrl: string;
  slackUrl: string;
  now?: () => Date;
  key?: string;
}

/** How Sign in with Slack ended, for the page the person lands on. */
export type LinkNotice = "linked" | "denied" | "failed" | "wrong_workspace";

type Refused = { ok: false; status: number; error: string };
export type StartLinkResult = { ok: true; location: string } | Refused;
export type FinishLinkResult = { ok: true; notice: LinkNotice } | Refused;

/** The Ratel user who pressed, or the prompt that the Slack user sees instead. */
export type SlackActor =
  | { linked: true; userId: string; userName: string }
  | { linked: false; prompt: { text: string; url: string } };

export const LINK_NOTICES: Record<LinkNotice, string> = {
  linked: "Your Slack account is connected to Ratel. Go back to Slack and press the button again.",
  denied: "Slack did not connect your account: you cancelled. Open the link from Slack again.",
  failed: "Slack did not confirm your account. Open the link from Slack again.",
  wrong_workspace:
    "You signed in to another Slack workspace. Open the link from Slack again and pick the workspace that Ratel posts to.",
};

const NOT_FOUND = "Not found.";
const SIGN_IN_FIRST = "Sign in to Ratel in this browser, then open the link from Slack again.";
const NOT_MEMBER = "Only a member of this organization can connect a Slack account to it.";
const RESTRICTED = "A support session cannot connect a Slack account.";
const NO_WORKSPACE = "This organization has no Slack workspace connected.";
const BAD_STATE = "This link is not valid any more. Open the link from Slack again.";
const PROMPT =
  "Connect your Slack account to Ratel first: open the link, sign in to Ratel, then sign in with Slack. Nothing was done.";

/** Where to send a person who opened the prompt's link. */
export async function startLink(
  rawOrganizationId: unknown,
  deps: LinkDeps,
): Promise<StartLinkResult> {
  const organizationId =
    typeof rawOrganizationId === "string" ? parseProjectUuid(rawOrganizationId) : null;
  if (!organizationId) return refused(400, BAD_STATE);
  const member = await memberOf(organizationId, deps);
  if (!member.ok) return member;
  if (!(await linkOn(organizationId, member.session, deps))) return refused(404, NOT_FOUND);
  const connection = await deps.connection(organizationId);
  const app = await usableApp(organizationId, deps);
  if (!connection || connection.lost || !app) return refused(409, NO_WORKSPACE);
  const state = makeLinkState(
    { actor: member.session.user.externalId, organizationId, teamId: connection.teamId },
    deps.now?.(),
    deps.key,
  );
  return {
    ok: true,
    location: slackSignInUrl(app.clientId, state, { ...deps, teamId: connection.teamId }),
  };
}

/**
 * What Slack sent the person back with. Without a state that this deployment made for this person
 * in the last 10 minutes, nothing is exchanged and nothing is linked.
 */
export async function finishLink(
  query: { state: string | null; code: string | null; error: string | null },
  deps: LinkDeps,
): Promise<FinishLinkResult> {
  const state = readLinkState(query.state, deps.now?.(), deps.key);
  if (!state) return refused(400, BAD_STATE);
  const member = await memberOf(state.organizationId, deps);
  if (!member.ok) return member;
  const { user } = member.session;
  if (user.externalId !== state.actor) return refused(400, BAD_STATE);
  if (!(await linkOn(state.organizationId, member.session, deps))) return refused(404, NOT_FOUND);

  const notice = await link(query, state, member.session, deps);
  await deps.observe({
    organization_id: state.organizationId,
    actor: user.externalId,
    outcome: notice,
  });
  return { ok: true, notice };
}

/** The Ratel user a Slack user linked in this organization, or the prompt to connect. */
export async function slackActor(
  who: { organizationId: string; teamId: string; slackUserId: string },
  deps: {
    find(who: {
      organizationId: string;
      teamId: string;
      slackUserId: string;
    }): Promise<SlackUserLink | null>;
    origin?: string;
  },
): Promise<SlackActor> {
  const found = await deps.find(who);
  if (found) return { linked: true, userId: found.userId, userName: found.userName };
  return {
    linked: false,
    prompt: { text: PROMPT, url: slackLinkStartUrl(who.organizationId, deps.origin) },
  };
}

async function link(
  query: { code: string | null; error: string | null },
  state: { organizationId: string; teamId: string },
  session: Session,
  deps: LinkDeps,
): Promise<LinkNotice> {
  if (query.error === "access_denied") return "denied";
  if (query.error || !query.code) return "failed";
  const app = await usableApp(state.organizationId, deps);
  if (!app) return "failed";
  const answer = await deps.call({
    method: "openid.connect.token",
    params: {
      code: query.code,
      redirect_uri: deps.redirectUrl,
      client_id: app.clientId,
      client_secret: app.clientSecret,
    },
    auth: app,
  });
  if (!answer.ok) return "failed";
  const { access_token: token, id_token: idToken } = answer.data;
  // Only the proof is kept: the user token that came with it is ended.
  if (typeof token === "string" && token)
    await deps.call({ method: "auth.revoke", auth: { token } });
  const claims = claimsOf(idToken);
  if (!claims) return "failed";
  if (claims.teamId !== state.teamId) return "wrong_workspace";
  const { user } = session;
  await deps.save({
    organizationId: state.organizationId,
    teamId: claims.teamId,
    slackUserId: claims.userId,
    userId: user.externalId,
    userName: user.name || user.username || user.email || user.externalId,
  });
  return "linked";
}

/**
 * The Slack user and workspace of an id token. It came straight from Slack's token endpoint over
 * TLS, so its signature needs no check (OpenID Connect Core 3.1.3.7).
 */
function claimsOf(idToken: unknown): { userId: string; teamId: string } | null {
  if (typeof idToken !== "string") return null;
  const [, payload] = idToken.split(".");
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    const userId = claims["https://slack.com/user_id"];
    const teamId = claims["https://slack.com/team_id"];
    return typeof userId === "string" && userId && typeof teamId === "string" && teamId
      ? { userId, teamId }
      : null;
  } catch {
    return null;
  }
}

async function memberOf(
  organizationId: string,
  deps: LinkDeps,
): Promise<{ ok: true; session: Session } | Refused> {
  const session = await deps.getSession();
  if (!session) return refused(401, SIGN_IN_FIRST);
  if (!membershipIn(session, organizationId)) return refused(403, NOT_MEMBER);
  if (await deps.isRestricted()) return refused(403, RESTRICTED);
  return { ok: true, session };
}

/** A saved secret that cannot be opened (another key) is no app. */
async function usableApp(
  organizationId: string,
  deps: LinkDeps,
): Promise<SlackAppCredentials | null> {
  try {
    return await deps.app(organizationId);
  } catch (error) {
    if (error instanceof SecretBoxError) return null;
    throw error;
  }
}

function refused(status: number, error: string): Refused {
  return { ok: false, status, error };
}

/** The link belongs to the agents: with their flag off it does not exist, and nothing is written. */
function linkOn(organizationId: string, session: Session, deps: LinkDeps): Promise<boolean> {
  return deps.enabled({ organizationId, actor: session.user.externalId }).catch(() => false);
}
