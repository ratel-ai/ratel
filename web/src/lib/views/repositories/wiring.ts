import { getConfig } from "@/config";
import { queueDetection } from "./code-agents/queue";
import type { CommitChangeDeps } from "./events/commit-change";
import { listGithubEvents } from "./events/store";
import { configuredGitHubApp } from "./github/app";
import { LOCAL_FAKE_GITHUB, localFakeGitHubOn, localFakeInstallLink } from "./github/local-fake";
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
 * minutes. Null until the App (its id, key, URL name and OAuth client) is configured. `returnTo`
 * is where the setup sends the person back; a path that `safeReturnTo` refuses is left out, and
 * the person lands on the repositories settings page.
 */
export function installLink(input: {
  projectId: string;
  userId: string;
  returnTo?: string | null;
}): string | null {
  if (localFakeGitHubOn()) {
    return localFakeInstallLink({
      ...input,
      returnTo: safeReturnTo(input.projectId, input.returnTo),
    });
  }
  const { appSlug, clientId, clientSecret } = getConfig().github;
  if (!configuredGitHubApp() || !appSlug || !clientId || !clientSecret) return null;
  const returnTo = safeReturnTo(input.projectId, input.returnTo);
  const state = signSetupState({ ...input, returnTo }, clientSecret);
  return `https://github.com/apps/${encodeURIComponent(appSlug)}/installations/new?${new URLSearchParams({ state })}`;
}

/** The secret that signs the setup `state`: the App's OAuth client secret, or the local fake's. */
export function setupStateSecret(): string | undefined {
  return localFakeGitHubOn() ? LOCAL_FAKE_GITHUB.secret : getConfig().github.clientSecret;
}
