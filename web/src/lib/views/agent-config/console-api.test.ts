import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentConfigActionDeps } from "@/lib/catalog/agent-config/actions";
import type { Prompt } from "@/lib/catalog/agent-config/schema";
import {
  type AgentConfigApiDeps,
  handleCreatePrompt,
  handleListModels,
  handlePublishPrompt,
} from "./console-api";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ID = "44444444-4444-4444-8444-444444444444";
const AT = new Date("2026-12-01T10:00:00Z");
const ROW: Prompt = {
  id: ID,
  projectId: PROJECT,
  name: "support-agent",
  description: "",
  text: "Hi.",
  status: "draft",
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  publishedAt: null,
};

function deps(
  over: Partial<AgentConfigApiDeps> = {},
  actions: Partial<AgentConfigActionDeps> = {},
) {
  const base: AgentConfigApiDeps = {
    getSession: async () => ({ user: { id: "u1", externalId: "user_1" } }),
    findProjectScope: async (projectId) => ({
      project: { id: projectId },
      organization: { id: "org-1" },
      role: "member",
    }),
    enabled: async () => true,
    isRestricted: async () => false,
    actions: () =>
      ({
        countLivePrompts: async () => 0,
        createPrompt: async () => ({ ok: true, row: ROW }),
        setPromptStatus: async () => ({
          ok: true,
          row: { ...ROW, status: "published", version: 2 },
        }),
        listModels: async () => [],
        ...actions,
      }) as AgentConfigActionDeps,
  };
  return { ...base, ...over };
}

const post = (body: unknown) =>
  new Request(`https://x/api/projects/${PROJECT}/prompts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("a member creates a prompt: 201 with the record", async () => {
  const res = await handleCreatePrompt(
    post({ name: "support-agent", text: "Hi." }),
    PROJECT,
    deps(),
  );
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.name, "support-agent");
  assert.equal(body.status, "draft");
});

test("an invalid body is 400 with the issues", async () => {
  const res = await handleCreatePrompt(post({ name: "Bad Name" }), PROJECT, deps());
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid");
  assert.ok(Array.isArray(body.issues));
});

test("signed out is 401; the switch off is 404; a support session may not write", async () => {
  const signedOut = await handleCreatePrompt(
    post({ name: "a", text: "x" }),
    PROJECT,
    deps({ getSession: async () => null }),
  );
  assert.equal(signedOut.status, 401);
  const off = await handleListModels(
    new Request(`https://x/api/projects/${PROJECT}/models`),
    PROJECT,
    deps({ enabled: async () => false }),
  );
  assert.equal(off.status, 404);
  const restricted = await handlePublishPrompt(
    post({}),
    PROJECT,
    ID,
    deps({ isRestricted: async () => true }),
  );
  assert.equal(restricted.status, 403);
});

test("a support session may still read", async () => {
  const res = await handleListModels(
    new Request(`https://x/api/projects/${PROJECT}/models?status=published`),
    PROJECT,
    deps({ isRestricted: async () => true }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), []);
});

test("a stale version on publish is 409 with the reason", async () => {
  const res = await handlePublishPrompt(
    post({ expectedVersion: 1 }),
    PROJECT,
    ID,
    deps({}, { setPromptStatus: async () => ({ ok: false, reason: "version_conflict" }) }),
  );
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "version_conflict");
});
