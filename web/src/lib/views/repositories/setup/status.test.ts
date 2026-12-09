import assert from "node:assert/strict";
import { test } from "node:test";
import { setupPromptFor } from "@/lib/views/sandboxes/setup-prompt";
import { type SetupStatusInput, setupStatus } from "./status";

const link = (over: Partial<SetupStatusInput["links"][number]> = {}) => ({
  repositoryId: 1,
  fullName: "acme/agents",
  defaultBranch: "main",
  installationId: 77,
  ciApiKeyId: null,
  setupPullRequestUrl: null,
  setupWorkflows: [] as Array<{ codeAgentId: string | null; path: string }>,
  ...over,
});

const agent = (over: Partial<SetupStatusInput["agents"][number]> = {}) => ({
  id: "a1",
  repositoryId: 1,
  name: "support",
  folder: "agents/support",
  language: "python",
  status: "active",
  dockerfilePath: null,
  configPath: null,
  sandboxPath: null,
  ...over,
});

test("no linked repository: the wizard starts at connect", () => {
  assert.equal(setupStatus({ links: [], agents: [], builds: [] }).step, "connect");
});

test("a linked repository with no code agent yet: the agents step", () => {
  const status = setupStatus({
    links: [link()],
    agents: [agent({ status: "missing" })],
    builds: [],
  });
  assert.equal(status.step, "agents");
  assert.deepEqual(status.repositories[0]?.agents, []);
});

test("proposes image with a Dockerfile, else simulated, until a path is chosen", () => {
  const status = setupStatus({
    links: [link()],
    agents: [
      agent({ id: "img", dockerfilePath: "agents/support/Dockerfile" }),
      agent({ id: "sim" }),
    ],
    builds: [],
  });
  assert.equal(status.step, "paths");
  assert.deepEqual(
    status.repositories[0]?.agents.map((a) => [a.id, a.proposedPath, a.sandboxPath]),
    [
      ["img", "image", null],
      ["sim", "simulated", null],
    ],
  );
});

test("without a builder (the open-source edition) it proposes image for each agent", () => {
  const status = setupStatus({
    links: [link()],
    agents: [agent({ id: "sim" })],
    builds: [],
    builderAvailable: false,
  });
  assert.deepEqual(
    status.repositories[0]?.agents.map((a) => [a.id, a.proposedPath]),
    [["sim", "image"]],
  );
});

test("the simulated agent shows its build state and why it waits", () => {
  const status = setupStatus({
    links: [link()],
    agents: [agent({ sandboxPath: "simulated" })],
    builds: [
      {
        codeAgentId: "a1",
        latest: { state: "waiting_for_traces", reasonText: "12 more traces are needed." },
      },
    ],
  });
  assert.deepEqual(status.repositories[0]?.agents[0]?.build, {
    state: "waiting_for_traces",
    reasonText: "12 more traces are needed.",
  });
});

test("every path chosen: the CI key, then the workflow for an image agent, then done", () => {
  const agents = [agent({ sandboxPath: "image" })];
  assert.equal(setupStatus({ links: [link()], agents, builds: [] }).step, "ci_key");
  const keyed = setupStatus({ links: [link({ ciApiKeyId: "k1" })], agents, builds: [] });
  assert.equal(keyed.step, "workflow");
  assert.equal(keyed.repositories[0]?.agents[0]?.setupPrompt, setupPromptFor("agents/support"));
  const done = setupStatus({
    links: [
      link({
        ciApiKeyId: "k1",
        setupPullRequestUrl: "https://github.com/acme/agents/pull/3",
        setupWorkflows: [{ codeAgentId: "a1", path: ".github/workflows/ratel.yml" }],
      }),
    ],
    agents,
    builds: [],
  });
  assert.equal(done.step, "done");
  assert.equal(done.complete, true);
});

test("only simulated agents: no CI key and no workflow step; the root folder prompts with '.'", () => {
  const simulated = setupStatus({
    links: [link()],
    agents: [agent({ sandboxPath: "simulated" })],
    builds: [],
  });
  assert.equal(simulated.step, "done");
  assert.equal(simulated.repositories[0]?.agents[0]?.setupPrompt, null);
  const root = setupStatus({
    links: [link({ ciApiKeyId: "k1" })],
    agents: [agent({ folder: "", sandboxPath: "image" })],
    builds: [],
  });
  assert.equal(root.repositories[0]?.agents[0]?.setupPrompt, setupPromptFor("."));
});

test("a second image agent without a workflow brings the workflow step back", () => {
  const status = setupStatus({
    links: [
      link({
        ciApiKeyId: "k1",
        setupPullRequestUrl: "https://github.com/acme/agents/pull/3",
        setupWorkflows: [{ codeAgentId: "a1", path: ".github/workflows/ratel.yml" }],
      }),
    ],
    agents: [
      agent({ sandboxPath: "image" }),
      agent({ id: "a2", folder: "agents/triage", sandboxPath: "image" }),
    ],
    builds: [],
  });
  assert.equal(status.step, "workflow");
});

test("a folder name that a shell would read gets no prompt", () => {
  const status = setupStatus({
    links: [link({ ciApiKeyId: "k1" })],
    agents: [agent({ folder: 'agents/$(id)"', sandboxPath: "image" })],
    builds: [],
  });
  assert.equal(status.repositories[0]?.agents[0]?.setupPrompt, null);
});
