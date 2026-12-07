import { createOctokitGitHubApp } from "./octokit";
import type { GitHubApp } from "./port";
import { githubAppSettings } from "./settings";

let configured: { key: string; app: GitHubApp } | null = null;

/**
 * The Ratel GitHub App of this deployment, from `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`, else
 * from the App an admin created in the console (`github/settings.ts`). `null` while neither has
 * an id and a key: then nothing calls GitHub. Built again only when the credentials change.
 */
export function configuredGitHubApp(): GitHubApp | null {
  const { appId, privateKey, clientId, clientSecret } = githubAppSettings();
  if (!appId || !privateKey) return null;
  const key = JSON.stringify([appId, privateKey, clientId, clientSecret]);
  if (configured?.key !== key) {
    configured = {
      key,
      app: createOctokitGitHubApp({ appId, privateKey, clientId, clientSecret }),
    };
  }
  return configured.app;
}
