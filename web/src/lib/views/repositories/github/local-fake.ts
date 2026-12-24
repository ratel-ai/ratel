import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { signSetupState } from "../setup-state";
import { CheckoutGitHubApp, readCheckout } from "./checkout-fake";
import type { FakeGitHubApp } from "./fake";

/**
 * A fake GitHub for local development, to walk the linked repositories journey with no GitHub
 * App: `GITHUB_APP_FAKE=1` (never in production). It replaces the App with the in-memory
 * {@link FakeGitHubApp}, which holds the demo repository of `scripts/demo-github-flow.mts`
 * (`ratel-demo/support-agents`, a TypeScript and a Python agent), and the install link goes
 * straight to the local setup route, as GitHub would after an install. Its state lives in the
 * server's memory: a restart forgets the pull requests and secrets it was given.
 */
export const LOCAL_FAKE_GITHUB = {
  installationId: 4711,
  account: "ratel-demo",
  repositoryId: 90_210,
  fullName: "ratel-demo/support-agents",
  /** The OAuth code the fake install hands the setup route. */
  code: "local-fake-github",
  /** Signs the setup `state` in place of the App's OAuth client secret. Not a secret. */
  secret: "local-fake-github-state",
} as const;

type Env = Record<string, string | undefined>;

export function localFakeGitHubOn(env: Env = process.env): boolean {
  return env.GITHUB_APP_FAKE === "1" && env.NODE_ENV !== "production";
}

/** Where `Connect GitHub` goes with the fake: the setup route, as GitHub sends a person back. */
export function localFakeInstallLink(input: {
  projectId: string;
  userId: string;
  returnTo?: string | null;
}): string {
  const state = signSetupState(input, LOCAL_FAKE_GITHUB.secret);
  const query = new URLSearchParams({
    installation_id: String(LOCAL_FAKE_GITHUB.installationId),
    setup_action: "install",
    code: LOCAL_FAKE_GITHUB.code,
    state,
  });
  return `/api/github/setup?${query}`;
}

/**
 * Where GitHub's authorization goes with the fake: the setup route with the fake's code and no
 * installation, as GitHub sends a person back after they authorize the App.
 */
export function localFakeAuthorizeLink(state: string): string {
  return `/api/github/setup?${new URLSearchParams({ code: LOCAL_FAKE_GITHUB.code, state })}`;
}

/**
 * The fake App with the demo repository at one commit on `main`, and each git checkout of
 * `GITHUB_APP_FAKE_CHECKOUTS` (paths, with a comma between) at its last commit.
 */
export function localFakeGitHubApp(env: Env = process.env): FakeGitHubApp {
  const files: Record<string, string> = JSON.parse(
    readFileSync(join(process.cwd(), "scripts", "demo-github-flow.repo.json"), "utf8"),
  );
  const sha = createHash("sha1").update(JSON.stringify(files)).digest("hex");
  const paths = (env.GITHUB_APP_FAKE_CHECKOUTS ?? "").split(",").filter(Boolean);
  const checkouts = paths.map((path, index) =>
    readCheckout(path, LOCAL_FAKE_GITHUB.repositoryId + 1 + index),
  );
  const app = new CheckoutGitHubApp(checkouts).addRepository(LOCAL_FAKE_GITHUB.installationId, {
    id: LOCAL_FAKE_GITHUB.repositoryId,
    fullName: LOCAL_FAKE_GITHUB.fullName,
    defaultBranch: "main",
    private: true,
    ownerType: "Organization",
    branches: { main: sha },
    commits: { [sha]: files },
  });
  for (const { repository } of checkouts) {
    app.addRepository(LOCAL_FAKE_GITHUB.installationId, repository);
  }
  app.userCodes.set(LOCAL_FAKE_GITHUB.code, [
    {
      id: LOCAL_FAKE_GITHUB.installationId,
      account: LOCAL_FAKE_GITHUB.account,
      repositoryIds: [
        LOCAL_FAKE_GITHUB.repositoryId,
        ...checkouts.map(({ repository }) => repository.id),
      ],
    },
  ]);
  return app;
}
