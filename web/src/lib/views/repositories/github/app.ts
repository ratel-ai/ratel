import { localFakeGitHubApp, localFakeGitHubOn } from "./local-fake";
import { createOctokitGitHubApp } from "./octokit";
import type { GitHubApp } from "./port";
import { githubAppSettings } from "./settings";

let configured: { key: string; app: GitHubApp } | null = null;
let fake: GitHubApp | undefined;

/**
 * The Ratel GitHub App of this deployment, from `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`, else
 * from the App an admin created in the console (`github/settings.ts`). `null` while neither has
 * an id and a key: then nothing calls GitHub. Built again only when the credentials change. In
 * local development, `GITHUB_APP_FAKE=1` gives the in-memory fake instead (`local-fake.ts`).
 */
export function configuredGitHubApp(): GitHubApp | null {
  if (localFakeGitHubOn()) {
    fake ??= localFakeGitHubApp();
    return fake;
  }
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
