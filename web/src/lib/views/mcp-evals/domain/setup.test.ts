import assert from "node:assert/strict";
import { test } from "node:test";
import { adviceFor, buildAdvice, buildOutput, buildProgress, setupOf } from "./setup";

type Server = Parameters<typeof setupOf>[0];
const READY = {
  waiting: false,
  building: false,
  error: null,
  newest: null,
  readyVersionId: "v1",
  ready: { commit: null, createdAt: "" },
  outdated: false,
  limitMinutes: 20,
};
const NONE = { ...READY, readyVersionId: null, ready: null };
const CHECK = { state: "none", message: null, next: null, log: null, at: null } as const;
const TOOL = { name: "a", description: "", inputSchema: {}, readOnly: true };

const failed = (over: { reason: string | null; log?: string | null }) => ({
  id: "v",
  status: "failed",
  commit: null,
  createdAt: "",
  startedAt: null,
  log: null,
  ...over,
});

const at = (over: Partial<Server> = {}) => {
  const { step, state } = setupOf({
    problem: null,
    image: READY,
    check: CHECK,
    tools: [TOOL],
    evals: [],
    hosts: [],
    secrets: [],
    ...over,
  });
  return `${step} ${state}`;
};

test("a new server goes through settings, build, tools and first eval, one at a time", () => {
  // Also after a person set a secret, which saves the profile: the token comes next.
  const secrets = [{ name: "KEY", set: true }];
  assert.equal(at({ image: NONE, tools: [], secrets }), "settings waiting");
  assert.equal(at({ image: { ...NONE, building: true }, tools: [] }), "build running");
  assert.equal(at({ tools: [] }), "tools waiting");
  assert.equal(at({ tools: [], check: { ...CHECK, state: "running" } }), "tools running");
  assert.equal(at(), "eval waiting");
  assert.equal(at({ evals: [{ id: "e", name: "E", kind: "mcp_call" }] }), "done waiting");
});

test("a failed step stays the present one, and a changed image setting asks for a new build", () => {
  assert.equal(at({ image: { ...NONE, error: "No source." } }), "build failed");
  const newest = failed({ reason: "x" });
  assert.equal(at({ image: { ...NONE, newest } }), "build failed");
  assert.equal(at({ image: { ...READY, newest } }), "build failed");
  assert.equal(at({ check: { ...CHECK, state: "failed" } }), "tools failed");
  assert.equal(at({ image: { ...READY, outdated: true } }), "build waiting");
});

test("a secret with no value or a refused host goes back to the settings", () => {
  assert.equal(at({ secrets: [{ name: "TOKEN", set: false }] }), "settings waiting");
  const hosts = (state: Server["hosts"][number]["state"]) => [
    { host: "api.example.com", state, permit: null, message: null },
  ];
  for (const state of ["refused", "alias", "unclear"] as const) {
    assert.equal(at({ hosts: hosts(state) }), "settings waiting", state);
  }
  // Each run checks the aliases again, so an answer that is not there stops nothing.
  for (const state of ["open", "checking", "unchecked"] as const) {
    assert.equal(at({ hosts: hosts(state) }), "eval waiting", state);
  }
  const problem = { reason: "missing", message: "Gone.", next: "Read again." };
  assert.equal(at({ problem }), "null waiting");
});

test("a failed build gives the next action", () => {
  const missing =
    'failed to compute cache key: failed to calculate checksum of ref x: "/web": not found';
  assert.match(buildAdvice(missing), /build context/);
  assert.match(buildAdvice('target stage "evals" could not be found'), /another stage/);
  assert.match(buildAdvice("npm ERR! code 1"), /Read the end of the output/);
});

test("the advice for a build past its limit names the slowest step, and not the end of the output", () => {
  const reason =
    "The build passed its limit of 20 minutes.\nSlowest step: [build 2/2] RUN pnpm (x) build (14 min 3 s, not finished)";
  const advice = buildAdvice(`#7 1.2 Running TypeScript\n> ${reason}`);
  assert.match(advice, /^Most of the time went to the step \[build 2\/2\] RUN pnpm \(x\) build\. /);
  assert.doesNotMatch(advice, /end of the output/);
  assert.match(
    buildAdvice("The build passed its limit of 20 minutes."),
    /does not show which step/,
  );
});

test("the advice for a build with no memory left says so", () => {
  assert.match(buildAdvice("process did not complete: cannot allocate memory"), /all the memory/);
});

test("the output of a failed build has its reason one time", () => {
  const log = "#7 1.2 x\n> The build passed its limit.\nSlowest step: a (1 s)";
  const reason = "The build passed its limit.\nSlowest step: a (1 s)";
  const output = (image: Parameters<typeof buildOutput>[0]) => buildOutput(image);
  assert.equal(output({ error: null, newest: failed({ reason, log }) }), log);
  const full = failed({ reason: "No machine is free.", log: "> writing the source" });
  assert.equal(output({ error: null, newest: full }), "> writing the source\nNo machine is free.");
  assert.equal(output({ error: null, newest: failed({ reason }) }), reason);
  assert.equal(output({ error: "No source.", newest: null }), "No source.");
});

test("a build that runs shows its time and its limit", () => {
  const newest = {
    ...failed({ reason: null }),
    status: "preparing",
    startedAt: "2026-12-29T00:39:06Z",
  };
  const line = (now: string, over = {}) =>
    buildProgress({ waiting: false, newest, limitMinutes: 20, ...over }, now);
  assert.equal(
    line("2026-12-29T00:39:20Z"),
    "The build runs for less than 1 min. Its limit is 20 min.",
  );
  assert.equal(line("2026-12-29T00:46:10Z"), "The build runs for 7 min. Its limit is 20 min.");
  assert.match(line("", { newest: null }), /waits for its start/);
  // After "Build again" the newest version is the one of the last build, until the new one is made.
  const later = "2026-12-29T03:00:00Z";
  assert.match(line(later, { waiting: true }), /waits for its start/);
  assert.match(line(later, { newest: { ...newest, status: "failed" } }), /waits for its start/);
});

test("a failed start gives the next action", () => {
  for (const [reason, next] of [
    ["The server did not accept the connection. Error POSTing (HTTP 401)", /token of the server/],
    ["The server did not accept the connection. HTTP 404", /path/],
    ["Nothing listens on the port 8080 of the server after 60 s.", /Check the port/],
    ["The server stopped before it took a connection.", /log/],
    ["Something else", /log/],
  ] as const) {
    assert.match(adviceFor(reason), next);
  }
});
