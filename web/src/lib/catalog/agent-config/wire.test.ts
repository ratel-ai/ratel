import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { promptVariables, renderPrompt } from "./domain";
import {
  agentConfigResponseSchema,
  configVersionOf,
  EMPTY_CONFIG_VERSION,
  toWireModel,
  toWirePrompt,
} from "./wire";

const vectors = JSON.parse(
  readFileSync(new URL("./__fixtures__/agent-config-vectors.json", import.meta.url), "utf8"),
) as {
  variables: { text: string; expected: string[] }[];
  render: {
    text: string;
    values: Record<string, string>;
    expected: { text: string; missing: string[] };
  }[];
  responses: { name: string; body: unknown }[];
};

test("the variables vectors hold", () => {
  for (const vector of vectors.variables) {
    assert.deepEqual(promptVariables(vector.text), vector.expected, vector.text);
  }
});

test("the render vectors hold", () => {
  for (const vector of vectors.render) {
    assert.deepEqual(renderPrompt(vector.text, vector.values), vector.expected, vector.text);
  }
});

test("every vector response parses as the wire response", () => {
  for (const { name, body } of vectors.responses) {
    assert.equal(agentConfigResponseSchema.safeParse(body).success, true, name);
  }
});

test("a prompt row goes on the wire under its name, with its variables", () => {
  const wire = toWirePrompt({
    name: "support-agent",
    description: "The system prompt.",
    text: "Hi {{customer}}.",
    version: 4,
  });
  assert.deepEqual(wire, {
    id: "support-agent",
    name: "support-agent",
    description: "The system prompt.",
    text: "Hi {{customer}}.",
    variables: ["customer"],
    version: 4,
  });
  assert.equal(agentConfigResponseSchema.shape.prompts.element.safeParse(wire).success, true);
});

test("a model row goes on the wire under its name, with its settings", () => {
  const wire = toWireModel({
    name: "fast",
    description: "",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    settings: { temperature: 0 },
    version: 1,
  });
  assert.deepEqual(wire, {
    id: "fast",
    name: "fast",
    description: "",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    settings: { temperature: 0 },
    version: 1,
  });
  assert.equal(agentConfigResponseSchema.shape.models.element.safeParse(wire).success, true);
});

test("the config version depends on the published revisions, not on their order", () => {
  const a = { kind: "prompt" as const, id: "p1", version: 2 };
  const b = { kind: "model" as const, id: "m1", version: 1 };
  assert.equal(configVersionOf([a, b]).hex, configVersionOf([b, a]).hex);
  assert.notEqual(configVersionOf([a, b]).hex, configVersionOf([{ ...a, version: 3 }, b]).hex);
  assert.notEqual(configVersionOf([a]).hex, configVersionOf([a, b]).hex);
  // The same id under the other kind is another revision.
  assert.notEqual(
    configVersionOf([{ kind: "prompt", id: "x", version: 1 }]).hex,
    configVersionOf([{ kind: "model", id: "x", version: 1 }]).hex,
  );
});

test("the config version of nothing published is the hash of nothing, as a strong ETag", () => {
  const { hex, etag } = configVersionOf([]);
  assert.equal(hex, EMPTY_CONFIG_VERSION);
  assert.equal(etag, `"${hex}"`);
});
