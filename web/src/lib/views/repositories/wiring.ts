import { getConfig } from "@/config";
import { getDb } from "@/lib/platform/db/client";
import { publicBaseUrl } from "@/lib/platform/public-url";
import { queueDetection } from "./code-agents/queue";
import type { CommitChangeDeps } from "./events/commit-change";
import { listGithubEvents } from "./events/store";
import { configuredGitHubApp } from "./github/app";
import { saveStoredGitHubApp } from "./github/credentials-store";
import { LOCAL_FAKE_GITHUB, localFakeGitHubOn, localFakeInstallLink } from "./github/local-fake";
import { buildGitHubAppManifest, convertManifestCode } from "./github/manifest";
import { type ManifestCallbackDeps, signManifestState } from "./github/manifest-flow";
import { loadGitHubAppSettings, rememberStoredGitHubApp } from "./github/settings";
import type { LinkDeps } from "./links";
import { safeReturnTo } from "./return-to";
import { signSetupState } from "./setup-state";
import {
  linkRepository,
  listRepositoryLinks,
  projectInstallations,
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
    link: (input) => linkRepository(input),
    unlink: (projectId, repositoryId) => unlinkRepository(projectId, repositoryId),
    detect: async (projectId, repositoryId) => {
      await queueDetection({ projectId, repositoryId });
    },
  };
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
