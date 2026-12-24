import assert from "node:assert/strict";
import { test } from "node:test";
import { profileSchema } from "./profile";
import { adviceFor, buildAdvice, setupOf } from "./setup";

type Server = Parameters<typeof setupOf>[0];
const READY = {
  waiting: false,
  building: false,
  error: null,
  newest: null,
  readyVersionId: "v1",
  ready: { commit: null, createdAt: "" },
  outdated: false,
};
const NONE = { ...READY, readyVersionId: null, ready: null };
const CHECK = { state: "none", message: null, next: null, log: null, at: null } as const;
const TOOL = { name: "a", description: "", inputSchema: {}, readOnly: true };

const at = (over: Partial<Server> = {}) => {
  const { step, state } = setupOf({
    problem: null,
    profileSet: true,
    profile: profileSchema.parse({ transport: "http", dockerfile: "Dockerfile" }),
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
  assert.equal(at({ profileSet: false, image: NONE, tools: [] }), "settings waiting");
  assert.equal(at({ image: NONE, tools: [] }), "build waiting");
  assert.equal(at({ image: { ...NONE, building: true }, tools: [] }), "build running");
  assert.equal(at({ tools: [] }), "tools waiting");
  assert.equal(at({ tools: [], check: { ...CHECK, state: "running" } }), "tools running");
  assert.equal(at(), "eval waiting");
  assert.equal(at({ evals: [{ id: "e", name: "E", kind: "mcp_call" }] }), "done waiting");
});

test("a failed step stays the present one, and a changed image setting asks for a new build", () => {
  assert.equal(at({ image: { ...NONE, error: "No source." } }), "build failed");
  const newest = { id: "v", status: "failed", reason: "x", commit: null, createdAt: "" };
  assert.equal(at({ image: { ...NONE, newest } }), "build failed");
  assert.equal(at({ image: { ...READY, newest } }), "build failed");
  assert.equal(at({ check: { ...CHECK, state: "failed" } }), "tools failed");
  assert.equal(at({ image: { ...READY, outdated: true } }), "build waiting");
});

test("a secret with no value or a refused host goes back to the settings", () => {
  assert.equal(at({ secrets: [{ name: "TOKEN", set: false }] }), "settings waiting");
  const host = { host: "api.example.com", state: "refused" as const, permit: null };
  assert.equal(at({ hosts: [host] }), "settings waiting");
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
