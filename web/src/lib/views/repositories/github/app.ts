import { getConfig } from "@/config";
import { createOctokitGitHubApp } from "./octokit";
import type { GitHubApp } from "./port";

let configured: GitHubApp | null | undefined;

/**
 * The Ratel GitHub App of this deployment, built once from `GITHUB_APP_ID` and
 * `GITHUB_APP_PRIVATE_KEY`. `null` when either is unset: then nothing calls GitHub.
 */
export function configuredGitHubApp(): GitHubApp | null {
  if (configured === undefined) {
    const { appId, privateKey, clientId, clientSecret } = getConfig().github;
    configured =
      appId && privateKey
        ? createOctokitGitHubApp({ appId, privateKey, clientId, clientSecret })
        : null;
  }
  return configured;
}
