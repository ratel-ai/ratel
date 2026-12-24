import { getConfig } from "@/config";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getDb } from "@/lib/platform/db/client";
import { publicBaseUrl } from "@/lib/platform/public-url";
import { queueDetection } from "./code-agents/queue";
import type { ConnectionDeps } from "./connection";
import type { CommitChangeDeps } from "./events/commit-change";
import { listGithubEvents } from "./events/store";
import { configuredGitHubApp } from "./github/app";
import { saveStoredGitHubApp } from "./github/credentials-store";
import {
  LOCAL_FAKE_GITHUB,
  localFakeAuthorizeLink,
  localFakeGitHubOn,
  localFakeInstallLink,
} from "./github/local-fake";
import { buildGitHubAppManifest, convertManifestCode } from "./github/manifest";
import { type ManifestCallbackDeps, signManifestState } from "./github/manifest-flow";
import { loadGitHubAppSettings, rememberStoredGitHubApp } from "./github/settings";
import type { LinkDeps } from "./links";
import { safeReturnTo } from "./return-to";
import type { SetupDeps } from "./setup";
import { signSetupState } from "./setup-state";
import {
  disconnectOrganizationInstallation,
  findInstallationOffer,
  grantOrganizationInstallation,
  linkGrantedRepository,
  listRepositoryLinks,
  organizationInstallations,
  projectInstallations,
  saveInstallationOffer,
  unlinkRepository,
} from "./store";

/** What a commit changed, on the stored events, the links and the deployment's GitHub App. */
export function commitChangeDeps(): CommitChangeDeps {
  return {
    app: configuredGitHubApp(),
    events: (projectId, filter) => listGithubEvents(projectId, filter),
    links: (projectId) => listRepositoryLinks(projectId),
  };
}

/** The link service on the database and the deployment's GitHub App. */
export function repositoryLinkDeps(): LinkDeps {
  return {
    app: configuredGitHubApp(),
    installations: (projectId) => projectInstallations(projectId),
    links: (projectId) => listRepositoryLinks(projectId),
    link: (input) => linkGrantedRepository(input),
    unlink: (projectId, repositoryId) => unlinkRepository(projectId, repositoryId),
    detect: async (projectId, repositoryId) => {
      await queueDetection({ projectId, repositoryId });
    },
  };
}

/**
 * The organization's GitHub connection on the database. `organizationOf` checks that the person
 * signed in now is a member of the project's organization (the console's project scope).
 */
export function repositoryConnectionDeps(
  organizationOf: ConnectionDeps["organizationOf"] = sessionOrganizationOf,
): ConnectionDeps {
  return {
    organizationOf,
    findOffer: (offerId, userId) => findInstallationOffer(offerId, userId),
    grantInstallation: (input) => grantOrganizationInstallation(input),
    organizationInstallations: (organizationId) => organizationInstallations(organizationId),
    disconnect: (organizationId, installationId) =>
      disconnectOrganizationInstallation(organizationId, installationId),
  };
}

/** The setup callback (`app/api/github/setup`) on the database, GitHub and the session. */
export async function setupCallbackDeps(): Promise<SetupDeps> {
  return {
    secret: await setupStateSecret(),
    app: configuredGitHubApp(),
    organizationOf: sessionOrganizationOf,
    grantInstallation: (input) => grantOrganizationInstallation(input),
    offerInstallations: (input) => saveInstallationOffer(input),
  };
}

/** The organization of the project when `userId` is the person signed in now and a member of it. */
async function sessionOrganizationOf(userId: string, projectId: string): Promise<string | null> {
  const scope = await findProjectScope(projectId);
  return scope !== null && scope.user.id === userId ? scope.organization.id : null;
}

/**
 * The link that installs the Ratel GitHub App for a project, with a signed `state` valid for 10
 * minutes. Null until the App (its id, key, URL name and OAuth client) is configured, from the env
 * or from the console. `returnTo` is where the setup sends the person back; a path that
 * `safeReturnTo` refuses is left out, and the person lands on the repositories settings page.
 */
export async function installLink(input: {
  projectId: string;
  userId: string;
  returnTo?: string | null;
}): Promise<string | null> {
  if (localFakeGitHubOn()) {
    return localFakeInstallLink({
      ...input,
      returnTo: safeReturnTo(input.projectId, input.returnTo),
    });
  }
  const { appSlug, clientId, clientSecret } = await loadGitHubAppSettings();
  if (!configuredGitHubApp() || !appSlug || !clientId || !clientSecret) return null;
  const returnTo = safeReturnTo(input.projectId, input.returnTo);
  const state = signSetupState({ ...input, returnTo }, clientSecret);
  return `https://github.com/apps/${encodeURIComponent(appSlug)}/installations/new?${new URLSearchParams({ state })}`;
}

/**
 * Whether this install has its GitHub App (or the local fake): `installLink` then gives a link.
 * The onboarding hides its GitHub step where it does not: making the App is an admin's setup.
 */
export async function gitHubAppReady(): Promise<boolean> {
  if (localFakeGitHubOn()) return true;
  if (!configuredGitHubApp()) return false;
  const { appSlug, clientId, clientSecret } = await loadGitHubAppSettings();
  return Boolean(appSlug && clientId && clientSecret);
}

/**
 * The in-app `Use an existing installation`: GitHub's authorization of the App (no install page),
 * with a signed `state` valid for 10 minutes. GitHub sends the person back to the setup URL with
 * an OAuth code, and the setup offers the installations GitHub lists for them. Null until the App
 * and its OAuth client are configured.
 */
export async function existingInstallationLink(input: {
  projectId: string;
  userId: string;
}): Promise<string | null> {
  if (localFakeGitHubOn()) {
    return localFakeAuthorizeLink(signSetupState(input, LOCAL_FAKE_GITHUB.secret));
  }
  const { clientId, clientSecret } = await loadGitHubAppSettings();
  if (!configuredGitHubApp() || !clientId || !clientSecret) return null;
  return authorizeUrl(clientId, signSetupState(input, clientSecret));
}

/**
 * Where the setup sends a person whom GitHub sent back without an OAuth code: GitHub's
 * authorization, which comes back to the setup URL (the App's first callback URL) with one.
 */
export async function githubAuthorizeLink(state: string): Promise<string | null> {
  if (localFakeGitHubOn()) return localFakeAuthorizeLink(state);
  const { clientId } = await loadGitHubAppSettings();
  return clientId ? authorizeUrl(clientId, state) : null;
}

function authorizeUrl(clientId: string, state: string): string {
  return `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, state })}`;
}

/**
 * The secret that signs the setup `state`: the App's OAuth client secret (from the env or the App
 * created in the console), or the local fake's.
 */
export async function setupStateSecret(): Promise<string | undefined> {
  if (localFakeGitHubOn()) return LOCAL_FAKE_GITHUB.secret;
  return (await loadGitHubAppSettings()).clientSecret;
}

/**
 * What Settings > Repositories offers before the App exists. `ready`: the App is set up.
 * `create`: an admin may create it with GitHub's manifest flow (the manifest and its signed
 * state). `needs_key`: no `RATEL_SECRET_KEY`, so nothing could be stored. `admin_only`: a member.
 */
export type GitHubAppSetupView =
  | { kind: "ready" }
  | { kind: "create"; manifest: string; state: string }
  | { kind: "needs_key" }
  | { kind: "admin_only" };

export async function githubAppSetupView(input: {
  projectId: string;
  userId: string;
  isAdmin: boolean;
}): Promise<GitHubAppSetupView> {
  const settings = await loadGitHubAppSettings();
  if (settings.source !== "none") return { kind: "ready" };
  if (!input.isAdmin) return { kind: "admin_only" };
  const key = getConfig().secrets.key;
  if (!key) return { kind: "needs_key" };
  return {
    kind: "create",
    manifest: JSON.stringify(buildGitHubAppManifest(publicBaseUrl())),
    state: signManifestState(input, key),
  };
}

/** The manifest callback on the database, GitHub and this person's role. */
export function manifestCallbackDeps(
  isAdmin: ManifestCallbackDeps["isAdmin"],
): ManifestCallbackDeps {
  return {
    secretKey: getConfig().secrets.key,
    isAdmin,
    convert: (code) => convertManifestCode(code),
    save: async (app, userId) => {
      await saveStoredGitHubApp(app, userId, getDb());
      rememberStoredGitHubApp(app);
    },
  };
}
