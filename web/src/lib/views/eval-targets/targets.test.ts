import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type AgentRow,
  type EvalTarget,
  evalTargets,
  filterTargets,
  type ServerRow,
  targetRepositories,
} from "./targets";

const agent = (over: Partial<AgentRow> = {}): AgentRow => ({
  id: "a1",
  name: "Support",
  codeKey: null,
  linkedKey: null,
  repositoryId: 1,
  repository: "acme/app",
  folder: "agents/support",
  dockerfilePath: "Dockerfile",
  configPath: "ratel.yaml",
  sandbox: null,
  pushedByCi: false,
  ...over,
});
const server = (over: Partial<ServerRow> = {}): ServerRow => ({
  id: "s1",
  name: "orders",
  codeName: null,
  repositoryId: 1,
  repository: "acme/app",
  entryPoint: "server.ts",
  problem: null,
  toolCount: 0,
  ...over,
});
const only = (agents: AgentRow[], servers: ServerRow[] = [], builder = false): EvalTarget => {
  const [target, ...rest] = evalTargets({ agents, servers, builder });
  assert.ok(target);
  assert.equal(rest.length, 0);
  return target;
};

test("an agent has the name of its traces, then the key in its code, then its own name", () => {
  const linked = only([agent({ linkedKey: "support_agent", codeKey: "support" })]);
  assert.deepEqual([linked.name, linked.codeName], ["support_agent", "Support"]);
  assert.equal(only([agent({ codeKey: "support" })]).name, "support");
  const plain = only([agent()]);
  assert.deepEqual([plain.name, plain.codeName], ["Support", null]);
});

test("an agent is ready with a sandbox, and otherwise says what it needs", () => {
  const ready = only([agent({ sandbox: "support" })]);
  assert.deepEqual([ready.state, ready.sandbox, ready.reason], ["ready", "support", null]);
  assert.match(only([agent({ pushedByCi: true })]).reason ?? "", /Your CI pushes its image/);
  assert.match(only([agent()]).reason ?? "", /No sandbox yet/);
  const unprepared = only([agent({ configPath: null })]);
  assert.equal(unprepared.state, "needs_setup");
  assert.match(unprepared.reason ?? "", /No ratel\.yaml/);
  // A builder makes the sandbox from the code, so the agent needs no file.
  assert.match(only([agent({ configPath: null })], [], true).reason ?? "", /No sandbox yet/);
});

test("a server is ready when its tools are read, and a server that cannot run says why", () => {
  assert.equal(only([], [server({ toolCount: 3 })]).state, "ready");
  assert.equal(only([], [server()]).state, "needs_setup");
  const problem = { reason: "no_dockerfile", message: "No Dockerfile.", next: "Add one." };
  const stuck = only([], [server({ problem, toolCount: 3 })]);
  assert.deepEqual([stuck.state, stuck.reason], ["cannot_run", "No Dockerfile. Add one."]);
});

test("the ready targets come first, then those to set up, then by name", () => {
  const problem = { reason: "missing", message: "Gone.", next: "Read again." };
  const targets = evalTargets({
    agents: [agent({ id: "a", name: "zeta" }), agent({ id: "b", name: "beta" })],
    servers: [
      server({ id: "c", name: "broken", problem }),
      server({ id: "d", name: "mail", toolCount: 1 }),
    ],
    builder: false,
  });
  assert.deepEqual(
    targets.map(({ name }) => name),
    ["mail", "beta", "zeta", "broken"],
  );
});

test("a search finds a target by its names, its repository and its place", () => {
  const targets = evalTargets({
    agents: [agent({ linkedKey: "support_agent" })],
    servers: [server({ name: "ratel-app", codeName: "platform", repository: "acme/tools" })],
    builder: false,
  });
  const found = (query: string) => filterTargets(targets, query).map(({ name }) => name);
  assert.deepEqual(found("  RATEL app"), ["ratel-app"]);
  assert.deepEqual(found("platform"), ["ratel-app"]);
  assert.deepEqual(found("acme/app"), ["support_agent"]);
  assert.deepEqual(found("server.ts"), ["ratel-app"]);
  assert.equal(found("").length, 2);
  assert.deepEqual(found("nothing"), []);
});

test("the repositories count what they have, those with results first", () => {
  const targets = evalTargets({
    agents: [agent({ repositoryId: 2, repository: "acme/big" })],
    servers: [server({ repositoryId: 2, repository: "acme/big" })],
    builder: false,
  });
  const link = (repositoryId: number, repository: string) => ({ repositoryId, repository });
  assert.deepEqual(
    targetRepositories([link(1, "acme/empty"), link(2, "acme/big"), link(3, "acme/new")], targets, {
      1: { state: "done", sha: "x", found: 0, at: "" },
      3: { state: "queued" },
    }),
    [
      { repositoryId: 2, repository: "acme/big", agents: 1, servers: 1, reading: "unknown" },
      { repositoryId: 1, repository: "acme/empty", agents: 0, servers: 0, reading: "done" },
      { repositoryId: 3, repository: "acme/new", agents: 0, servers: 0, reading: "running" },
    ],
  );
});
