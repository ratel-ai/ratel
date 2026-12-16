import assert from "node:assert/strict";
import { test } from "node:test";
import type { PromptVersionDeps } from "@/lib/catalog/agent-config/actions";
import type { Prompt } from "@/lib/catalog/agent-config/schema";
import { agentConfigOperations } from "./agent-config";

/** `publish_prompt` with a version or a candidate, and `list_prompt_versions` (RTL-2303). */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const PROMPT_ID = "44444444-4444-4444-8444-444444444444";
const AT = new Date("2026-12-01T10:00:00Z");

const live: Prompt = {
  id: PROMPT_ID,
  projectId: PROJECT,
  name: "support-agent",
  description: "",
  text: "Hi.",
  status: "published",
  version: 3,
  createdAt: AT,
  updatedAt: AT,
  publishedAt: AT,
};

function operation(id: string, versions: PromptVersionDeps) {
  const op = agentConfigOperations({
    actions: () => {
      throw new Error("not used");
    },
    versions: () => versions,
  }).find((entry) => entry.id === id);
  assert.ok(op);
  return op;
}

const ctx = {
  projectId: PROJECT,
  organizationId: null,
  auth: { kind: "user", externalUserId: "user-1" },
} as unknown as Parameters<ReturnType<typeof operation>["execute"]>[0];

test("publish_prompt with a version restores it, in the caller's name", async () => {
  const calls: unknown[][] = [];
  const op = operation("publish_prompt", {
    listPromptVersions: async () => [],
    publishPromptVersion: async (...args) => {
      calls.push(args);
      return { ok: true, row: live };
    },
  });
  const params = op.params.parse({ promptId: PROMPT_ID, version: 1, expectedVersion: 2 });
  const result = await op.execute(ctx, params);
  assert.equal((result.data as { prompt: { version: number } }).prompt.version, 3);
  assert.deepEqual(calls[0]?.slice(0, 3), [
    PROJECT,
    PROMPT_ID,
    { version: 1, expectedVersion: 2, actor: "user-1" },
  ]);
});

test("publish_prompt with a candidate publishes its proposed edit too", async () => {
  const published: unknown[] = [];
  const op = agentConfigOperations({
    actions: () => {
      throw new Error("not used");
    },
    versions: () => ({
      listPromptVersions: async () => [],
      publishPromptVersion: async () => ({ ok: true, row: live }),
    }),
    afterCandidatePublished: async (input) => {
      published.push(input);
    },
  }).find((entry) => entry.id === "publish_prompt");
  assert.ok(op);
  const candidateId = "55555555-5555-4555-8555-555555555555";
  await op.execute(ctx, op.params.parse({ promptId: PROMPT_ID, candidateId }));
  assert.deepEqual(published, [{ projectId: PROJECT, candidateId, version: 3, actor: "user-1" }]);
});

test("publish_prompt with a stale candidate answers conflict", async () => {
  const op = operation("publish_prompt", {
    listPromptVersions: async () => [],
    publishPromptVersion: async () => ({ ok: false, reason: "stale_base" }),
  });
  const params = op.params.parse({
    promptId: PROMPT_ID,
    candidateId: "55555555-5555-4555-8555-555555555555",
  });
  await assert.rejects(op.execute(ctx, params), /live prompt changed/);
});
