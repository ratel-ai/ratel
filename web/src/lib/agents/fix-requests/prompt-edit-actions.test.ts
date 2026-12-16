import assert from "node:assert/strict";
import { test } from "node:test";
import {
  openPromptEditPullRequestAsMember,
  type PromptEditActionDeps,
  publishPromptEditAsMember,
} from "./prompt-edit-actions";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const FIX = "prompt:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function deps(over: Partial<PromptEditActionDeps> = {}): PromptEditActionDeps {
  return {
    getSession: async () => ({ user: { id: "u1", externalId: "user-1", name: "Ann" } }),
    findProjectScope: async () => ({ project: { id: PROJECT }, organization: { id: "org-1" } }),
    isRestricted: async () => false,
    enabled: async () => true,
    apply: () => {
      throw new Error("no database here");
    },
    ...over,
  };
}

test("a support session, the switch off or another fix kind is refused before any write", async () => {
  assert.deepEqual(
    await publishPromptEditAsMember(
      { projectId: PROJECT, fixId: FIX },
      deps({ isRestricted: async () => true }),
    ),
    { ok: false, error: "A support session cannot write to the agent." },
  );
  assert.deepEqual(
    await publishPromptEditAsMember(
      { projectId: PROJECT, fixId: FIX },
      deps({ enabled: async () => false }),
    ),
    { ok: false, error: "Prompt edits are not on here." },
  );
  assert.deepEqual(
    await openPromptEditPullRequestAsMember({ projectId: PROJECT, fixId: "craft:1" }, deps()),
    { ok: false, error: "The request is invalid." },
  );
});
