import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { RepositoriesSettings } from "@/components/console/repositories/RepositoriesSettings";
import { BuildStep } from "@/components/console/sandboxes/create/BuildStep";
import { RepositoryStep } from "@/components/console/sandboxes/create/RepositoryStep";
import { TargetStep } from "@/components/console/sandboxes/create/TargetStep";
import { NewSandbox } from "@/components/console/sandboxes/NewSandboxDialog";
import { SandboxesList } from "@/components/console/sandboxes/SandboxesList";
import type { EvalTarget, TargetRepository } from "@/lib/views/eval-targets/targets";
import type { SandboxListModel } from "@/lib/views/sandboxes/page-model";
import { renderWithRouter } from "../settings/test-support";
import { parseChoices, wizardTrail } from "./create-wizard";
import { NEW_SANDBOX_WORDS, sandboxCreateEntry, sandboxEntryWords } from "./entry-words";

/** Decision no-builder-wording: without a builder no page offers a simulated agent. */

const AGENT = "0b6f4c2e-9a51-4d1e-8f3a-2c7d5e9b1a00";
const SERVER = "1c7a5d3f-0b62-4e2f-9a4b-3d8e6f0c2b11";
const MODEL: SandboxListModel = {
  projectId: "p1",
  canEdit: true,
  sandboxes: [],
  projectSecrets: [],
  problems: [],
} as unknown as SandboxListModel;

const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const WIZARD = "/project/p1/sandbox-builds/new/agent";

/** The list page: the New sandbox of its header (the page draws it), then the body of the list. */
function listHtml(entry = true): string {
  const create = entry ? ({ kind: "wizard", href: WIZARD } as const) : null;
  const shared = { projectName: "Agent", ratelUrl: "https://ratel.example", create };
  return [
    renderWithRouter(createElement(NewSandbox, { projectId: MODEL.projectId, ...shared })),
    renderWithRouter(
      createElement(SandboxesList, { model: MODEL, now: "2026-12-01T10:00:00.000Z", ...shared }),
    ),
  ].join("");
}

const target = (over: Partial<EvalTarget>): EvalTarget => ({
  kind: "agent",
  id: AGENT,
  name: "support",
  codeName: null,
  repositoryId: 7,
  repository: "acme/agents",
  place: "agents/support",
  state: "needs_setup",
  reason: "No sandbox yet.",
  sandbox: null,
  ...over,
});
const found = (over: Partial<TargetRepository>): TargetRepository => ({
  repositoryId: 7,
  repository: "acme/agents",
  agents: 1,
  servers: 1,
  reading: "done",
  ...over,
});

function targetStep(
  search: Record<string, string>,
  targets: EvalTarget[],
  repositories: TargetRepository[],
  githubReady = true,
): { html: string; text: string } {
  const choices = parseChoices(search);
  const html = renderWithRouter(
    createElement(TargetStep, {
      projectId: "p1",
      trail: wizardTrail("p1", "agent", choices),
      choices,
      targets,
      repositories,
      githubReady,
      other: "Another way",
      canWrite: true,
    }),
  );
  return { html, text: visible(html) };
}

function buildStep(builderAvailable: boolean): string {
  const choices = parseChoices({ repo: "7", agent: AGENT, path: "simulated" });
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
  assert.equal(words.firstAgent, "Add your first agent");
  for (const text of Object.values(words)) assert.doesNotMatch(text, /simulated/i);
});

test("with a builder the words are the simulated agent ones", () => {
  const words = sandboxEntryWords(true);
  assert.equal(words.firstAgent, "Build your first simulated agent");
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

test("with a GitHub entry New sandbox opens the list of what Ratel found", () => {
  const html = listHtml();
  assert.equal(html.match(/>New sandbox</g)?.length, 2, "header + empty state");
  assert.equal(html.match(new RegExp(`href="${WIZARD}"`, "g"))?.length, 2);
  assert.match(visible(html), new RegExp(NEW_SANDBOX_WORDS.emptyState));
});

test("with no GitHub entry the list has the push steps in the header only", () => {
  const html = listHtml(false);
  assert.equal(html.match(/>New sandbox</g)?.length, 1);
  assert.doesNotMatch(html, /sandbox-builds/);
});

test("the first step shows the agents and the servers of all repositories, with their state", () => {
  const server = target({
    kind: "mcp_server",
    id: SERVER,
    name: "ratel-app",
    codeName: "platform",
    state: "cannot_run",
    reason: "No Dockerfile. Add one.",
  });
  const { html, text } = targetStep({}, [target({}), server], [found({})]);
  assert.match(text, /Agents\s+1.*support.*acme\/agents.*No sandbox yet\..*Needs setup/);
  assert.match(text, /MCP servers\s+1.*ratel-app.*platform in the code.*No Dockerfile.*Cannot run/);
  assert.match(text, /MCP servers\s+1.*Agents\s+1/, "the servers come first");
  assert.doesNotMatch(targetStep({}, [target({})], [found({})]).text, /MCP servers\s+\d/);
  assert.match(text, /Add a repository/);
  assert.match(html, new RegExp(`href="/project/p1/evals/servers/${SERVER}"`));
  assert.match(html, new RegExp(`href="/project/p1/sandbox-builds/new/sandbox[^"]*${AGENT}"`));
  assert.doesNotMatch(html, /type="search"/, "a short list needs no search");
  const many = Array.from({ length: 6 }, (_, i) => target({ id: `a${i}` }));
  assert.match(targetStep({}, many, [found({})]).html, /type="search"/);
});

test("a repository with nothing names and links the ones that have results", () => {
  const empty = found({ repositoryId: 9, repository: "acme/infra", agents: 0, servers: 0 });
  const full = found({ agents: 17 });
  const { html, text } = targetStep({ repo: "9" }, [target({})], [full, empty]);
  assert.match(text, /Nothing found in acme\/infra/);
  assert.match(text, /acme\/agents\s+17 agents and 1 MCP server/);
  assert.match(html, /href="\/project\/p1\/sandbox-builds\/new\/agent\?repo=7"/);
  assert.match(text, /Read the code again/);
});

test("the first step waits while Ratel reads a repository, and says when a read did not finish", () => {
  const reading = found({ agents: 0, servers: 0, reading: "running" });
  const search = { repo: "7", since: String(Date.now()) };
  const wait = targetStep(search, [], [reading]).text;
  assert.match(wait, /Ratel reads acme\/agents/);
  assert.match(wait, /Another way/, "the wait has a way out");
  const lost = { ...reading, reading: "unknown" as const };
  assert.match(targetStep(search, [], [lost]).text, /did not finish reading/);
  const none = targetStep({}, [], []);
  assert.match(none.text, /Add the repository that holds your agent/);
  const unread = targetStep({}, [], [lost]).text;
  assert.match(unread, /did not finish reading acme\/agents/);
  assert.doesNotMatch(unread, /Ratel looked in/);
});

test("with no GitHub App the first step says who sets it up, and offers no repository", () => {
  const { html, text } = targetStep({}, [], [], false);
  assert.match(text, /An admin creates it in Settings/);
  assert.match(html, /href="\/project\/p1\/settings\/repositories"/);
  assert.doesNotMatch(text, /Add a repository/);
  assert.match(text, /Another way/);
});

test("the Repository step says what each linked repository has before the click", () => {
  const repository = { repositoryId: 7, fullName: "acme/agents", defaultBranch: "main" };
  const text = visible(
    renderWithRouter(
      createElement(RepositoryStep, {
        projectId: "p1",
        trail: wizardTrail("p1", "repository", parseChoices({})),
        goal: "sandbox",
        repositories: [
          { ...repository, found: found({}) },
          {
            ...repository,
            repositoryId: 9,
            fullName: "acme/infra",
            found: found({ agents: 0, servers: 0 }),
          },
          { ...repository, repositoryId: 10, fullName: "acme/new", found: null },
          {
            ...repository,
            repositoryId: 11,
            fullName: "acme/lost",
            found: found({ agents: 0, servers: 0, reading: "unknown" }),
          },
        ],
        selected: null,
        manageUrl: null,
        canWrite: true,
      }),
    ),
  );
  assert.match(text, /acme\/agents\s+1 agent and 1 MCP server\s+Linked/);
  assert.match(text, /acme\/infra\s+No agent or MCP server found\s+Linked/);
  assert.match(text, /acme\/new\s+main/);
  assert.match(text, /acme\/lost\s+Ratel did not finish reading the code/);
});

test("with no GitHub connection the Repository step connects GitHub instead of a list", () => {
  const step = (connectUrl: string | null) =>
    visible(
      renderWithRouter(
        createElement(RepositoryStep, {
          projectId: "p1",
          trail: wizardTrail("p1", "repository", parseChoices({})),
          goal: "sandbox",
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
  assert.doesNotMatch(unconnected, /Link the repository/);
  assert.match(step(null), /Link the repository/);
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
