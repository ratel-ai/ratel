import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { RepositoriesSettings } from "@/components/console/repositories/RepositoriesSettings";
import { BuildStep } from "@/components/console/sandboxes/create/BuildStep";
import { RepositoryStep } from "@/components/console/sandboxes/create/RepositoryStep";
import {
  NewSandboxChoice,
  NewSandboxDialog,
} from "@/components/console/sandboxes/NewSandboxDialog";
import { SandboxesList } from "@/components/console/sandboxes/SandboxesList";
import type { SandboxListModel } from "@/lib/views/sandboxes/page-model";
import { renderWithRouter } from "../settings/test-support";
import { wizardTrail } from "./create-wizard";
import { NEW_SANDBOX_WORDS, sandboxCreateEntry, sandboxEntryWords } from "./entry-words";

/** Decision no-builder-wording: without a builder no page offers a simulated agent. */

const AGENT = "0b6f4c2e-9a51-4d1e-8f3a-2c7d5e9b1a00";
const MODEL: SandboxListModel = {
  projectId: "p1",
  canEdit: true,
  sandboxes: [],
  projectSecrets: [],
  problems: [],
} as unknown as SandboxListModel;

const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const WIZARD = "/project/p1/sandbox-builds/new/repository";

/** The list page: its header's New sandbox (the page draws it), then the list's body. */
function listHtml(builderAvailable: boolean, entry = true): string {
  const create = entry ? ({ kind: "wizard", href: WIZARD } as const) : null;
  const words = sandboxEntryWords(builderAvailable);
  const shared = { projectName: "Agent", ratelUrl: "https://ratel.example", create, words };
  return [
    renderWithRouter(createElement(NewSandboxDialog, { projectId: MODEL.projectId, ...shared })),
    renderWithRouter(
      createElement(SandboxesList, { model: MODEL, now: "2026-12-01T10:00:00.000Z", ...shared }),
    ),
  ].join("");
}

function choice(builderAvailable: boolean): string {
  return renderWithRouter(
    createElement(NewSandboxChoice, {
      wizardHref: WIZARD,
      githubLine: sandboxEntryWords(builderAvailable).githubLine,
      onPush: () => {},
    }),
  );
}

function buildStep(builderAvailable: boolean): string {
  const choices = { repo: 7, agent: AGENT, path: "simulated" as const, since: null };
  return visible(
    renderWithRouter(
      createElement(BuildStep, {
        projectId: "p1",
        trail: wizardTrail("p1", "build", choices),
        choices,
        agentName: "support",
        sandboxesHref: "/project/p1/sandboxes",
        defaultNotify: null,
        canWrite: true,
        builderAvailable,
      }),
    ),
  );
}

function settings(builderAvailable: boolean): string {
  return visible(
    renderWithRouter(
      createElement(RepositoriesSettings, {
        projectId: "p1",
        root: "/project/p1/settings/repositories",
        repositories: {
          configured: true,
          installations: [
            { installationId: 1, account: "acme", accountType: "Organization", reachable: true },
          ],
          linked: [
            {
              repositoryId: 7,
              installationId: 1,
              fullName: "acme/agents",
              defaultBranch: "main",
              linkedAt: "2026-12-01T10:00:00.000Z",
            },
          ],
          available: [],
        },
        agents: { agents: [], agentKeys: [] },
        pane: { kind: "repository" as const, repositoryId: 7 },
        installUrl: null,
        appSetup: { kind: "ready" as const },
        appCreated: false,
        installed: null,
        restricted: false,
        firstBuild: {
          href: "/project/p1/sandbox-builds/new/repository",
          label: sandboxEntryWords(builderAvailable).firstAgent,
        },
      }),
    ),
  );
}

test("without a builder the words name an agent from GitHub, never a simulated agent", () => {
  const words = sandboxEntryWords(false);
  assert.equal(words.wizardTitle, "Add agent from GitHub");
  assert.equal(words.firstAgent, "Add your first agent");
  for (const text of Object.values(words)) assert.doesNotMatch(text, /simulated/i);
});

test("with a builder the words are the simulated agent ones", () => {
  const words = sandboxEntryWords(true);
  assert.equal(words.wizardTitle, "Create simulated agent");
  assert.equal(words.firstAgent, "Build your first simulated agent");
  assert.match(words.githubLine, /simulated agent/);
});

test("the entry is the wizard when GitHub is connected or can be connected", () => {
  const base = { connected: true, installUrl: null, wizardHref: WIZARD };
  assert.deepEqual(sandboxCreateEntry(base), { kind: "wizard", href: WIZARD });
  assert.deepEqual(
    sandboxCreateEntry({ ...base, connected: false, installUrl: "https://github.com/apps/x" }),
    { kind: "wizard", href: WIZARD },
  );
  assert.equal(sandboxCreateEntry({ ...base, connected: false }), null);
});

test("with a GitHub entry the header and the empty state each show one New sandbox button", () => {
  for (const builder of [false, true]) {
    const html = listHtml(builder);
    assert.equal(html.match(/>New sandbox</g)?.length, 2, "header + empty state");
    assert.match(visible(html), new RegExp(NEW_SANDBOX_WORDS.emptyState));
    assert.doesNotMatch(visible(html), /Add agent from GitHub|Create simulated agent/);
  }
});

test("with no GitHub entry the list has the New sandbox dialog in the header only", () => {
  const html = listHtml(false, false);
  assert.equal(html.match(/>New sandbox</g)?.length, 1);
  assert.match(
    visible(html),
    /Push your agent with ratel push\. New sandbox shows the three steps\./,
  );
});

test("New sandbox offers Push your image and Connect a GitHub repository, the second opens the wizard", () => {
  const html = choice(false);
  const text = visible(html);
  assert.match(text, /Push your image/);
  assert.match(text, /Connect a GitHub repository/);
  assert.match(html, new RegExp(`href="${WIZARD}"`));
  assert.doesNotMatch(text, /simulated/i);
  assert.match(visible(choice(true)), /simulated agent/);
});

test("with no GitHub connection the Repository step connects GitHub instead of a list", () => {
  const step = (connectUrl: string | null) =>
    visible(
      renderWithRouter(
        createElement(RepositoryStep, {
          projectId: "p1",
          trail: wizardTrail("p1", "repository", {
            repo: null,
            agent: null,
            path: null,
            since: null,
          }),
          repositories: [],
          selected: null,
          manageUrl: null,
          connectUrl,
          canWrite: true,
        }),
      ),
    );
  const unconnected = step("https://github.com/apps/ratel/installations/new?state=s");
  assert.match(unconnected, /Connect GitHub/);
  assert.match(unconnected, /GitHub brings you back to this step/);
  assert.doesNotMatch(unconnected, /Find agents/);
  assert.match(step(null), /Find agents/);
});

test("no entry text says that GitHub comes first", () => {
  for (const builder of [false, true]) {
    for (const html of [listHtml(builder), choice(builder)]) {
      assert.doesNotMatch(visible(html), /GitHub first/i);
    }
  }
});

test("the Build step without a builder only says the sandbox comes with the first push", () => {
  const without = buildStep(false);
  assert.match(without, /after the first push of the workflow/);
  assert.doesNotMatch(without, /simulated|Build the sandbox/i);
  const withBuilder = buildStep(true);
  assert.match(withBuilder, /Build the sandbox/);
  assert.match(withBuilder, /simulated environment/);
});

test("the Settings button follows the builder", () => {
  const without = settings(false);
  assert.match(without, /Add your first agent/);
  assert.doesNotMatch(without, /simulated agent/i);
  assert.match(settings(true), /Build your first simulated agent/);
});
