import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { RepositoriesSettings } from "@/components/console/repositories/RepositoriesSettings";
import { BuildStep } from "@/components/console/sandboxes/create/BuildStep";
import { SandboxesList } from "@/components/console/sandboxes/SandboxesList";
import type { SandboxListModel } from "@/lib/views/sandboxes/page-model";
import { renderWithRouter } from "../settings/test-support";
import { wizardTrail } from "./create-wizard";
import { sandboxEntryWords } from "./entry-words";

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

function list(builderAvailable: boolean): string {
  return visible(
    renderWithRouter(
      createElement(SandboxesList, {
        model: MODEL,
        projectName: "Agent",
        ratelUrl: "https://ratel.example",
        now: "2026-12-01T10:00:00.000Z",
        create: { kind: "wizard", href: "/project/p1/sandbox-builds/new/repository" },
        words: sandboxEntryWords(builderAvailable),
      }),
    ),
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
          installations: [{ installationId: 1, account: "acme", reachable: true }],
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
  assert.equal(words.create, "Add agent from GitHub");
  assert.equal(words.wizardTitle, "Add agent from GitHub");
  assert.equal(words.firstAgent, "Add your first agent");
  assert.equal(
    words.emptyState,
    "Add an agent from your GitHub code, or push your agent with ratel push.",
  );
  for (const text of Object.values(words)) assert.doesNotMatch(text, /simulated/i);
});

test("with a builder the words are the simulated agent ones", () => {
  const words = sandboxEntryWords(true);
  assert.equal(words.create, "Create simulated agent");
  assert.equal(words.wizardTitle, "Create simulated agent");
  assert.equal(words.firstAgent, "Build your first simulated agent");
  assert.equal(
    words.emptyState,
    "Create a simulated agent from your GitHub code, or push your agent with ratel push.",
  );
});

test("the list button and the empty state follow the builder", () => {
  const without = list(false);
  assert.match(without, /Add agent from GitHub/);
  assert.match(without, /Add an agent from your GitHub code/);
  assert.doesNotMatch(without, /simulated/i);
  const withBuilder = list(true);
  assert.match(withBuilder, /Create simulated agent/);
  assert.match(withBuilder, /Create a simulated agent from your GitHub code/);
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
