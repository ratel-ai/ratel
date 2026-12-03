import type { GitHubApp } from "./github/port";
import { safeReturnTo } from "./return-to";
import { verifySetupState } from "./setup-state";

/**
 * After an install, GitHub sends the person to the setup URL with the installation id, an OAuth
 * code and the `state` Ratel put on the install link. `completeSetup` grants the installation to
 * the project only when all of these hold:
 *
 * - the state is signed by Ratel and not expired (10 minutes);
 * - the person signed in now is the person who started the install;
 * - that person is a member of the project;
 * - GitHub reports the installation for that person (the code trades for their installations).
 *
 * The grant holds only the repositories of the installation that the person reaches on GitHub.
 *
 * The App's OAuth client secret signs the state and trades the code: without it nothing passes.
 */
export type SetupInput = {
  state: string | null;
  code: string | null;
  installationId: string | null;
  /** The person signed in now, or null. */
  sessionUserId: string | null;
};

export type SetupDeps = {
  /** The App's OAuth client secret. */
  secret: string | undefined;
  app: GitHubApp | null;
  /** `githubRepositories` for the project. Off, the setup answers as if it did not exist. */
  enabled(projectId: string): Promise<boolean>;
  isMember(userId: string, projectId: string): Promise<boolean>;
  grantInstallation(input: {
    projectId: string;
    installationId: number;
    account: string;
    repositoryIds: number[];
    grantedBy: string;
  }): Promise<void>;
  now?: () => number;
};

export type SetupRefusal =
  | "not_configured"
  | "not_found"
  | "bad_state"
  | "not_signed_in"
  | "other_user"
  | "not_member"
  | "bad_request"
  | "not_your_installation";

export type SetupResult =
  | {
      ok: true;
      projectId: string;
      installationId: number;
      account: string;
      /** The state's `returnTo` when `safeReturnTo` passes it for the project, else null. */
      returnTo: string | null;
    }
  | { ok: false; reason: SetupRefusal; status: 400 | 401 | 403 | 404 };

export async function completeSetup(input: SetupInput, deps: SetupDeps): Promise<SetupResult> {
  if (!deps.secret || !deps.app) return refuse("not_configured", 404);
  const state = verifySetupState(input.state, deps.secret, deps.now?.() ?? Date.now());
  if (!state) return refuse("bad_state", 400);
  if (!(await deps.enabled(state.projectId).catch(() => false))) return refuse("not_found", 404);
  if (!input.sessionUserId) return refuse("not_signed_in", 401);
  if (input.sessionUserId !== state.userId) return refuse("other_user", 403);
  if (!(await deps.isMember(state.userId, state.projectId))) return refuse("not_member", 403);
  const installationId = Number(input.installationId);
  if (!input.code || !Number.isSafeInteger(installationId) || installationId <= 0) {
    return refuse("bad_request", 400);
  }
  const installation = await deps.app
    .userInstallation(input.code, installationId)
    .catch(() => null);
  if (!installation) return refuse("not_your_installation", 403);
  // Only the repositories the person reaches: an org-wide installation is not theirs to give.
  await deps.grantInstallation({
    projectId: state.projectId,
    installationId,
    account: installation.account,
    repositoryIds: installation.repositoryIds,
    grantedBy: state.userId,
  });
  return {
    ok: true,
    projectId: state.projectId,
    installationId,
    account: installation.account,
    returnTo: safeReturnTo(state.projectId, state.returnTo),
  };
}

function refuse(reason: SetupRefusal, status: 400 | 401 | 403 | 404): SetupResult {
  return { ok: false, reason, status };
}
