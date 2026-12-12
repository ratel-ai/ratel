import { openSecret, sealSecret } from "@/lib/platform/secret-box";

/** Where an install may send the person back, besides the project's Notifications page. */
export type InstallReturn = "onboarding";

/** Who started an install, and where. */
export interface InstallState {
  actor: string;
  organizationId: string;
  projectId: string;
  /** Set when the install started from the onboarding flow. */
  returnTo?: InstallReturn;
}

/** The return an install may name, or undefined: a fixed name, never an address. */
export function installReturnOf(raw: unknown): InstallReturn | undefined {
  return raw === "onboarding" ? raw : undefined;
}

/** Who started Sign in with Slack, to link which organization's workspace. */
export interface LinkState {
  actor: string;
  organizationId: string;
  teamId: string;
}

const BINDING = "slack_install_state";
const LINK_BINDING = "slack_link_state";
const TTL_MS = 10 * 60_000;
const MAX_LENGTH = 2_000;

/** The `state` of an install: authenticated and encrypted with the deployment's key, for 10 minutes. */
export function makeState(state: InstallState, now: Date = new Date(), key?: string): string {
  return seal(state, BINDING, now, key);
}

/** Null when it is missing, changed, made with another key or expired. */
export function readState(raw: unknown, now: Date = new Date(), key?: string): InstallState | null {
  const state = open<InstallState>(raw, BINDING, now, key);
  if (!state) return null;
  const { actor, organizationId, projectId } = state;
  const returnTo = installReturnOf(state.returnTo);
  return { actor, organizationId, projectId, ...(returnTo ? { returnTo } : {}) };
}

/** The `state` of Sign in with Slack, under the same rules as an install's. */
export function makeLinkState(state: LinkState, now: Date = new Date(), key?: string): string {
  return seal(state, LINK_BINDING, now, key);
}

export function readLinkState(
  raw: unknown,
  now: Date = new Date(),
  key?: string,
): LinkState | null {
  const state = open<LinkState>(raw, LINK_BINDING, now, key);
  if (!state) return null;
  const { actor, organizationId, teamId } = state;
  return { actor, organizationId, teamId };
}

function seal(state: object, binding: string, now: Date, key?: string): string {
  return sealSecret(JSON.stringify({ ...state, expires: now.getTime() + TTL_MS }), binding, key);
}

function open<T>(raw: unknown, binding: string, now: Date, key?: string): T | null {
  if (typeof raw !== "string" || raw.length > MAX_LENGTH) return null;
  try {
    const state = JSON.parse(openSecret(raw, binding, key)) as T & { expires: number };
    return state.expires > now.getTime() ? state : null;
  } catch {
    return null;
  }
}
