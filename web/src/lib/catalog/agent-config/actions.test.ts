import assert from "node:assert/strict";
import { test } from "node:test";
import { type AgentConfigActionDeps, MAX_LIVE_ITEMS, modelActions, promptActions } from "./actions";
import type { ModelConfig, Prompt } from "./schema";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ID = "44444444-4444-4444-8444-444444444444";
const AT = new Date("2026-12-01T10:00:00Z");

function promptRow(overrides: Partial<Prompt> = {}): Prompt {
  return {
    id: ID,
    projectId: PROJECT,
    name: "support-agent",
    description: "",
    text: "Hi {{customer}}.",
    status: "draft",
    version: 1,
    createdAt: AT,
    updatedAt: AT,
    publishedAt: null,
    ...overrides,
  };
}

function modelRow(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id: ID,
    projectId: PROJECT,
    name: "support-agent",
    description: "",
    provider: "anthropic",
    model: "claude-opus-5-5",
    settings: {},
    status: "draft",
    version: 1,
    createdAt: AT,
    updatedAt: AT,
    publishedAt: null,
    ...overrides,
  };
}

/** Fakes that record what was written; each test overrides what it needs. */
function fakes(overrides: Partial<AgentConfigActionDeps> = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  const record =
    <T>(name: string, value: T) =>
    async (...args: unknown[]) => {
      calls.push({ name, args });
      return value;
    };
  const deps: AgentConfigActionDeps = {
    listPrompts: record("listPrompts", [promptRow()]),
    getPrompt: record("getPrompt", promptRow()),
    countLivePrompts: record("countLivePrompts", 0),
    createPrompt: record("createPrompt", { ok: true, row: promptRow() }),
    updatePrompt: record("updatePrompt", { ok: true, row: promptRow({ version: 2 }) }),
    setPromptStatus: record("setPromptStatus", {
      ok: true,
      row: promptRow({ status: "published" }),
    }),
    listModels: record("listModels", [modelRow()]),
    getModel: record("getModel", modelRow()),
    countLiveModels: record("countLiveModels", 0),
    createModel: record("createModel", { ok: true, row: modelRow() }),
    updateModel: record("updateModel", { ok: true, row: modelRow({ version: 2 }) }),
    setModelStatus: record("setModelStatus", { ok: true, row: modelRow({ status: "archived" }) }),
    ...overrides,
  };
  return { deps, calls };
}

test("creating a prompt validates the body and returns the record with its variables", async () => {
  const { deps, calls } = fakes();
  const result = await promptActions.create(
    PROJECT,
    { name: "support-agent", text: "Hi {{customer}}." },
    deps,
  );
  assert.ok(result.ok);
  assert.deepEqual(result.data.variables, ["customer"]);
  assert.equal(result.data.createdAt, AT.toISOString());
  const create = calls.find((call) => call.name === "createPrompt");
  assert.deepEqual(create?.args[0], {
    projectId: PROJECT,
    name: "support-agent",
    description: "",
    text: "Hi {{customer}}.",
    status: "draft",
  });
});

test("an invalid body is refused with its issues and writes nothing", async () => {
  const { deps, calls } = fakes();
  const result = await promptActions.create(PROJECT, { name: "Bad Name", text: "" }, deps);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.refusal, "invalid");
  assert.deepEqual(result.issues?.map((issue) => issue.path).sort(), ["name", "text"]);
  assert.equal(
    calls.some((call) => call.name === "createPrompt"),
    false,
  );
});

test("a project at the live-item limit cannot create another", async () => {
  const { deps } = fakes({ countLiveModels: async () => MAX_LIVE_ITEMS });
  const result = await modelActions.create(
    PROJECT,
    { name: "fast", provider: "anthropic", model: "claude-haiku-5-5" },
    deps,
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.refusal, "limit");
});

test("a storage refusal reads in words: a taken name, a newer version, a missing item", async () => {
  const conflict = fakes({ createPrompt: async () => ({ ok: false, reason: "name_conflict" }) });
  const taken = await promptActions.create(
    PROJECT,
    { name: "support-agent", text: "x" },
    conflict.deps,
  );
  assert.deepEqual(taken.ok ? null : [taken.refusal, taken.message], [
    "name_conflict",
    "A prompt named support-agent already exists in this project.",
  ]);

  const stale = fakes({ updateModel: async () => ({ ok: false, reason: "version_conflict" }) });
  const edited = await modelActions.edit(
    PROJECT,
    ID,
    { expectedVersion: 1, model: "x" },
    stale.deps,
  );
  assert.equal(edited.ok ? null : edited.refusal, "version_conflict");

  const gone = fakes({ getPrompt: async () => null });
  const read = await promptActions.get(PROJECT, ID, gone.deps);
  assert.deepEqual(read.ok ? null : [read.refusal, read.message], [
    "not_found",
    "No prompt with that ID in this project.",
  ]);
});

test("an id that is not a UUID is not found, and nothing is read", async () => {
  const { deps, calls } = fakes();
  const result = await modelActions.get(PROJECT, "not-a-uuid", deps);
  assert.equal(result.ok ? null : result.refusal, "not_found");
  assert.equal(calls.length, 0);
});

test("an edit passes only the fields it changes, under the version it read", async () => {
  const { deps, calls } = fakes();
  const result = await promptActions.edit(PROJECT, ID, { expectedVersion: 1, text: "New." }, deps);
  assert.ok(result.ok);
  const update = calls.find((call) => call.name === "updatePrompt");
  assert.deepEqual(update?.args.slice(0, 4), [PROJECT, ID, 1, { text: "New." }]);
});

test("publish and archive move the status under the version guard", async () => {
  const { deps, calls } = fakes();
  const published = await promptActions.transition(
    PROJECT,
    ID,
    "publish",
    { expectedVersion: 1 },
    deps,
  );
  assert.ok(published.ok);
  const archived = await modelActions.transition(PROJECT, ID, "archive", {}, deps);
  assert.ok(archived.ok);
  assert.deepEqual(
    calls.filter((call) => call.name.startsWith("set")).map((call) => call.args.slice(0, 4)),
    [
      [PROJECT, ID, "published", { expectedVersion: 1 }],
      [PROJECT, ID, "archived", { expectedVersion: undefined }],
    ],
  );
});

test("a list may be narrowed to one status; an unknown status is refused", async () => {
  const { deps, calls } = fakes();
  const listed = await modelActions.list(PROJECT, { status: "published" }, deps);
  assert.ok(listed.ok);
  assert.deepEqual(calls[0], { name: "listModels", args: [PROJECT, { status: "published" }] });
  const bad = await modelActions.list(PROJECT, { status: "live" }, deps);
  assert.equal(bad.ok ? null : bad.refusal, "invalid");
});
