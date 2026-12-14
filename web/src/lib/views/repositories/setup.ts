import type { GitHubApp, UserInstallation } from "./github/port";
import { safeReturnTo } from "./return-to";
import { signSetupState, verifySetupState } from "./setup-state";

/**
 * GitHub sends the person to the setup URL after they install the App, after they change an
 * installation that exists (`Configure`, `setup_action=update`), and after they authorize the App
 * (the in-app `Use an existing installation`). It brings an OAuth code and the `state` Ratel put on
 * the link, and `installation_id` after an install or an update. `completeSetup` connects an
 * installation to the project's ORGANIZATION (each project of it then sees the installation) only
 * when all of these hold:
 *
 * - the state is signed by Ratel and not expired (10 minutes);
 * - the person signed in now is the person who started;
 * - that person is a member of the project's organization;
 * - GitHub lists the installation for that person (the code trades for their installations).
 *   An `installation_id` in the query is never trusted on its own.
 *
 * Then:
 *
 * - with an installation (from the query, or the state's hint) and a code: `granted`;
 * - with an installation and no code (a setup URL without OAuth): `authorize`, to get the code
 *   from GitHub, with a state that keeps the installation;
 * - with a code and no installation: `choose`, an offer of the person's installations, to pick
 *   one in the console.
 *
 * The grant holds only the repositories of the installation that the person can push to. The
 * App's OAuth client secret signs the state and trades the code: without it nothing passes.
 */
export type SetupInput = {
  state: string | null;
  code: string | null;
  installationId: string | null;
  /** GitHub's `setup_action`: `install`, `update`, or absent after an authorization. */
  setupAction?: string | null;
  /** The person signed in now, or null. */
  sessionUserId: string | null;
};

export type GrantInput = {
  organizationId: string;
  installationId: number;
  account: string;
  repositoryIds: number[];
  grantedBy: string;
};

export type OfferInput = {
  userId: string;
  organizationId: string;
  projectId: string;
  installations: UserInstallation[];
};

export type SetupDeps = {
  /** The App's OAuth client secret. */
  secret: string | undefined;
  app: GitHubApp | null;
  /** The organization of the project when the person is a member of it, else null. */
  organizationOf(userId: string, projectId: string): Promise<string | null>;
  grantInstallation(input: GrantInput): Promise<void>;
  /** Keeps the person's installations for them to pick one; returns the offer's id. */
  offerInstallations(input: OfferInput): Promise<string>;
  now?: () => number;
};

export type SetupRefusal =
  | "not_configured"
  | "bad_state"
  | "not_signed_in"
  | "other_user"
  | "not_member"
  | "bad_request"
  | "not_your_installation";

export type SetupResult =
  | {
      ok: true;
      kind: "granted";
      projectId: string;
      installationId: number;
      account: string;
      /** The state's `returnTo` when `safeReturnTo` passes it for the project, else null. */
      returnTo: string | null;
    }
  | {
      ok: true;
      /**
       * GitHub's own `Configure` page (not a link of Ratel) changed an installation: there is no
       * state, so nothing is connected. A repository added there shows in Ratel once a member
       * connects the installation again; a removed one leaves with its webhook.
       */
      kind: "updated";
    }
  | {
      ok: true;
      /** Send the person to GitHub's OAuth authorization with this state. */
      kind: "authorize";
      state: string;
    }
  | {
      ok: true;
      /** Send the person to the console to pick one installation of the offer. */
      kind: "choose";
      projectId: string;
      offerId: string;
    }
  | { ok: false; reason: SetupRefusal; status: 400 | 401 | 403 | 404 };

export async function completeSetup(input: SetupInput, deps: SetupDeps): Promise<SetupResult> {
  if (!deps.secret || !deps.app) return refuse("not_configured", 404);
  if (!input.state && input.setupAction === "update") return { ok: true, kind: "updated" };
  const state = verifySetupState(input.state, deps.secret, deps.now?.() ?? Date.now());
  if (!state) return refuse("bad_state", 400);
  if (!input.sessionUserId) return refuse("not_signed_in", 401);
  if (input.sessionUserId !== state.userId) return refuse("other_user", 403);
  const organizationId = await deps.organizationOf(state.userId, state.projectId);
  if (!organizationId) return refuse("not_member", 403);
  const named = input.installationId === null ? null : Number(input.installationId);
  if (named !== null && (!Number.isSafeInteger(named) || named <= 0)) {
    return refuse("bad_request", 400);
  }
  const installationId = named ?? state.installationId;
  if (!input.code) {
    if (installationId === null) return refuse("bad_request", 400);
    return {
      ok: true,
      kind: "authorize",
      state: signSetupState({ ...state, installationId }, deps.secret),
    };
  }
  const installations = await deps.app.userInstallations(input.code).catch(() => null);
  if (!installations) return refuse("not_your_installation", 403);
  if (installationId === null) {
    const offerId = await deps.offerInstallations({
      userId: state.userId,
      organizationId,
      projectId: state.projectId,
      installations,
    });
    return { ok: true, kind: "choose", projectId: state.projectId, offerId };
  }
  const installation = installations.find((candidate) => candidate.id === installationId);
  if (!installation) return refuse("not_your_installation", 403);
  // Only the repositories the person reaches: an org-wide installation is not theirs to give.
  await deps.grantInstallation({
    organizationId,
    installationId,
    account: installation.account,
    repositoryIds: installation.repositoryIds,
    grantedBy: state.userId,
  });
  return {
    ok: true,
    kind: "granted",
    projectId: state.projectId,
    installationId,
    account: installation.account,
    returnTo: safeReturnTo(state.projectId, state.returnTo),
  };
}

function refuse(reason: SetupRefusal, status: 400 | 401 | 403 | 404): SetupResult {
  return { ok: false, reason, status };
}
