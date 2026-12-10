import type { OnboardingStepId } from "./steps";

/**
 * What the github and slack panels of /onboarding show, from the data their features already
 * keep. Pure: the panels read the data, these decide.
 */

/**
 * The onboarding flow of a project, at one step when given (the stepper's `flowStepHref`). The
 * GitHub and Slack installs come back here.
 */
export function onboardingHref(projectId: string, step?: OnboardingStepId): string {
  const path = `/onboarding/${encodeURIComponent(projectId)}`;
  return step ? `${path}?${new URLSearchParams({ step })}` : path;
}

type Repository = { repositoryId: number; fullName: string };

export type GitHubPanelInput = {
  /** An organization admin: only one links a repository (`linkRepositoryAction`). */
  isAdmin: boolean;
  /** The GitHub App exists on this install, so it has an install link. */
  appReady: boolean;
  /** The installations granted to the project. */
  installations: number;
  linked: readonly Repository[];
  /** Repositories the installations reach that the project does not link yet. */
  available: readonly Repository[];
  agents: readonly {
    id: string;
    repositoryId: number;
    repository: string | null;
    folder: string;
    name: string;
    status: string;
  }[];
  /** A detection of code agents is queued or running. */
  detecting: boolean;
};

export type FoundAgent = {
  id: string;
  name: string;
  folder: string;
  repository: string | null;
  repositoryId: number;
};

export type GitHubPanel =
  /** No GitHub App on this install: an admin creates it in Settings › Repositories. */
  | { kind: "app_missing" }
  /** Nothing installed: install the App. */
  | { kind: "connect" }
  /** Not an admin and nothing linked: an admin links, the person may skip. */
  | { kind: "ask_admin" }
  /** Installed, nothing linked: pick a repository. */
  | { kind: "pick"; repositories: Repository[] }
  /** Linked, the detection runs and found nothing yet. */
  | { kind: "detecting"; repositories: string[] }
  | { kind: "agents"; agents: FoundAgent[]; detecting: boolean }
  /** Linked, the detection is over and found no agent. */
  | { kind: "no_agents"; repositories: string[] };

export function githubPanel(input: GitHubPanelInput): GitHubPanel {
  const agents = input.agents
    .filter((agent) => agent.status !== "missing")
    .map(({ id, name, folder, repository, repositoryId }) => ({
      id,
      name,
      folder,
      repository,
      repositoryId,
    }));
  if (input.linked.length > 0) {
    const repositories = input.linked.map((repository) => repository.fullName);
    if (agents.length > 0) return { kind: "agents", agents, detecting: input.detecting };
    return input.detecting
      ? { kind: "detecting", repositories }
      : { kind: "no_agents", repositories };
  }
  if (!input.isAdmin) return { kind: "ask_admin" };
  if (!input.appReady) return { kind: "app_missing" };
  if (input.installations === 0) return { kind: "connect" };
  return {
    kind: "pick",
    repositories: input.available.map(({ repositoryId, fullName }) => ({
      repositoryId,
      fullName,
    })),
  };
}

export type SlackPanelInput = {
  /** This deployment can keep secrets. */
  canStore: boolean;
  /** There is an app to install. */
  configured: boolean;
  /** The edition supplies the app: nobody configures one. */
  editionOwned: boolean;
  connection: { teamName: string; lost: boolean } | null;
  /** An organization admin: only one installs the app or picks the cards' channel. */
  isAdmin: boolean;
  /** The project agent's card channel; undefined when the project has no agent. */
  cardChannel: { channelId: string; channelName: string } | null | undefined;
};

export type SlackPanel =
  | { kind: "cannot_store" }
  /** The edition supplies the app and has none now. */
  | { kind: "unavailable" }
  /** No app: an admin configures it in the organization's Settings › Slack. */
  | { kind: "configure" }
  | { kind: "install"; again: boolean }
  | { kind: "ask_admin"; what: "install" | "configure" }
  | {
      kind: "connected";
      teamName: string;
      /** The project agent's card channel, null without the agent. */
      cards: {
        channel: { channelId: string; channelName: string } | null;
        canPick: boolean;
      } | null;
    };

export function slackPanel(input: SlackPanelInput): SlackPanel {
  const { connection } = input;
  if (connection && !connection.lost) {
    return {
      kind: "connected",
      teamName: connection.teamName,
      cards:
        input.cardChannel === undefined
          ? null
          : { channel: input.cardChannel, canPick: input.isAdmin },
    };
  }
  if (!input.canStore) return { kind: "cannot_store" };
  if (input.configured) {
    return input.isAdmin
      ? { kind: "install", again: connection !== null }
      : { kind: "ask_admin", what: "install" };
  }
  if (input.editionOwned) return { kind: "unavailable" };
  return input.isAdmin ? { kind: "configure" } : { kind: "ask_admin", what: "configure" };
}
