import assert from "node:assert/strict";
import { test } from "node:test";
import { agentConfigRoots, MODELS_ROOT, PROMPTS_ROOT } from "./agent-config-tree";
import { filterCatalogTree, treeItemKeys } from "./tree";

const at = "2026-12-01T10:00:00.000Z";
const prompt = (id: string, name: string, status: "draft" | "published" | "archived") => ({
  id,
  name,
  status,
  description: "",
  text: `You help ${name}.`,
});
const model = (id: string, name: string, status: "draft" | "published" | "archived") => ({
  id,
  name,
  status,
  description: "",
  provider: "anthropic",
  model: "claude-haiku-5-5",
  updatedAt: at,
});

test("Prompts and Models are two roots, each grouped by status in the skills' order", () => {
  const roots = agentConfigRoots(
    [prompt("p2", "triage", "draft"), prompt("p1", "support", "published")],
    [model("m1", "fast", "archived")],
  );
  assert.deepEqual(
    roots.map((root) => [root.id, root.label, root.count]),
    [
      [PROMPTS_ROOT, "Prompts", 2],
      [MODELS_ROOT, "Models", 1],
    ],
  );
  assert.deepEqual(
    roots[0].children?.map((group) => [group.label, group.count]),
    [
      ["Published", 1],
      ["Drafts", 1],
    ],
  );
  assert.deepEqual(treeItemKeys(roots), ["prompt:p1", "prompt:p2", "model:m1"]);
});

test("an empty side still shows its root, so it says it is empty", () => {
  const roots = agentConfigRoots([], []);
  assert.deepEqual(
    roots.map((root) => [root.label, root.count, root.children?.length]),
    [
      ["Prompts", 0, 0],
      ["Models", 0, 0],
    ],
  );
});

test("the tree search finds a prompt by its text and a model by its model id", () => {
  const roots = agentConfigRoots(
    [prompt("p1", "support", "published"), prompt("p2", "triage", "published")],
    [model("m1", "fast", "published")],
  );
  assert.deepEqual(treeItemKeys(filterCatalogTree(roots, "help triage")), ["prompt:p2"]);
  assert.deepEqual(treeItemKeys(filterCatalogTree(roots, "haiku")), ["model:m1"]);
});
