import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type GitHubPanelInput,
  githubPanel,
  onboardingHref,
  type SlackPanelInput,
  slackPanel,
} from "./panels";

const PROJECT = "11111111-1111-4111-8111-111111111111";

const REPO = { repositoryId: 7, fullName: "acme/support-bot" };
const AGENT = {
  id: "a1",
  repositoryId: 7,
  repository: "acme/support-bot",
  folder: "agents/triage",
  name: "Triage",
  status: "active",
};

const github = (over: Partial<GitHubPanelInput> = {}): GitHubPanelInput => ({
  isAdmin: true,
  appReady: true,
  installations: 0,
  linked: [],
  available: [],
  agents: [],
  detecting: false,
  ...over,
});

test("the onboarding address names the project and, when given, the step", () => {
  assert.equal(onboardingHref(PROJECT), `/onboarding/${PROJECT}`);
  assert.equal(onboardingHref(PROJECT, "github"), `/onboarding/${PROJECT}?step=github`);
});

test("github: an admin with the App ready and nothing installed connects GitHub", () => {
  assert.deepEqual(githubPanel(github()), { kind: "connect" });
});

test("github: without the App, an admin creates it and anyone else asks an admin", () => {
  assert.deepEqual(githubPanel(github({ appReady: false })), { kind: "app_missing" });
  assert.deepEqual(githubPanel(github({ appReady: false, isAdmin: false })), {
    kind: "ask_admin",
  });
});

test("github: a member who is not an admin is told who links, until a repository is linked", () => {
  assert.deepEqual(githubPanel(github({ isAdmin: false })), { kind: "ask_admin" });
  assert.deepEqual(
    githubPanel(github({ isAdmin: false, installations: 1, available: [{ ...REPO }] })),
    { kind: "ask_admin" },
  );
});

test("github: installed and nothing linked, an admin picks a repository", () => {
  assert.deepEqual(githubPanel(github({ installations: 1, available: [REPO] })), {
    kind: "pick",
    repositories: [REPO],
  });
  // An installation that reaches no repository still asks to pick (and to add some on GitHub).
  assert.deepEqual(githubPanel(github({ installations: 1 })), { kind: "pick", repositories: [] });
});

test("github: linked and the detection runs, with no agent yet", () => {
  assert.deepEqual(githubPanel(github({ linked: [REPO], detecting: true })), {
    kind: "detecting",
    repositories: ["acme/support-bot"],
  });
});

test("github: the agents found, with their folders and repository; missing ones are left out", () => {
  const missing = { ...AGENT, id: "a2", name: "Gone", status: "missing" };
  assert.deepEqual(
    githubPanel(github({ linked: [REPO], agents: [AGENT, missing], detecting: true })),
    {
      kind: "agents",
      detecting: true,
      agents: [
        {
          id: "a1",
          name: "Triage",
          folder: "agents/triage",
          repository: "acme/support-bot",
          repositoryId: 7,
        },
      ],
    },
  );
});

test("github: linked, detection over and no agent: says so; a member sees the same once linked", () => {
  const view = { kind: "no_agents", repositories: ["acme/support-bot"] };
  assert.deepEqual(githubPanel(github({ linked: [REPO] })), view);
  assert.deepEqual(githubPanel(github({ linked: [REPO], isAdmin: false })), view);
});

const slack = (over: Partial<SlackPanelInput> = {}): SlackPanelInput => ({
  canStore: true,
  configured: true,
  editionOwned: false,
  connection: null,
  isAdmin: true,
  cardChannel: undefined,
  ...over,
});

test("slack: an admin installs the organization's app; again after the connection was lost", () => {
  assert.deepEqual(slackPanel(slack()), { kind: "install", again: false });
  assert.deepEqual(slackPanel(slack({ connection: { teamName: "Acme", lost: true } })), {
    kind: "install",
    again: true,
  });
});

test("slack: a member asks an admin to install, or to configure the app first", () => {
  assert.deepEqual(slackPanel(slack({ isAdmin: false })), { kind: "ask_admin", what: "install" });
  assert.deepEqual(slackPanel(slack({ isAdmin: false, configured: false })), {
    kind: "ask_admin",
    what: "configure",
  });
});

test("slack: without an app an admin configures it, unless the edition supplies it", () => {
  assert.deepEqual(slackPanel(slack({ configured: false })), { kind: "configure" });
  assert.deepEqual(slackPanel(slack({ configured: false, editionOwned: true })), {
    kind: "unavailable",
  });
});

test("slack: a deployment that cannot keep secrets cannot connect", () => {
  assert.deepEqual(slackPanel(slack({ canStore: false })), { kind: "cannot_store" });
});

test("slack: connected, with the card channel when the project agent is on", () => {
  const connection = { teamName: "Acme", lost: false };
  assert.deepEqual(slackPanel(slack({ connection })), {
    kind: "connected",
    teamName: "Acme",
    cards: null,
  });
  assert.deepEqual(slackPanel(slack({ connection, cardChannel: null })), {
    kind: "connected",
    teamName: "Acme",
    cards: { channel: null, canPick: true },
  });
  const channel = { channelId: "C1", channelName: "agent" };
  assert.deepEqual(slackPanel(slack({ connection, cardChannel: channel, isAdmin: false })), {
    kind: "connected",
    teamName: "Acme",
    cards: { channel, canPick: false },
  });
  // A live connection wins over a deployment that lost its key store since.
  assert.equal(slackPanel(slack({ connection, canStore: false })).kind, "connected");
});
