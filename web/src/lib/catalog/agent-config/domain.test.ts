import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createModelInput,
  createPromptInput,
  editModelInput,
  editPromptInput,
  promptVariables,
  renderPrompt,
} from "./domain";

test("promptVariables lists each {{name}} once, in the order the text first uses it", () => {
  assert.deepEqual(
    promptVariables("Hi {{ customer }}. You work for {{company}}. Bye {{customer}}."),
    ["customer", "company"],
  );
});

test("promptVariables ignores what is not a variable", () => {
  assert.deepEqual(promptVariables("{single} {{1st}} {{a-b}} {{ }} {{{x}}"), ["x"]);
  assert.deepEqual(promptVariables("No variables here."), []);
});

test("renderPrompt fills the variables it has and reports the ones it has not", () => {
  const rendered = renderPrompt("Hi {{ customer }} from {{company}}, {{customer}}.", {
    customer: "Ada",
  });
  assert.equal(rendered.text, "Hi Ada from {{company}}, Ada.");
  assert.deepEqual(rendered.missing, ["company"]);
});

test("renderPrompt inserts a value as it is, never as another template", () => {
  const rendered = renderPrompt("{{a}} and {{b}}", { a: "{{b}}", b: "$& $1" });
  assert.equal(rendered.text, "{{b}} and $& $1");
  assert.deepEqual(rendered.missing, []);
});

test("a prompt needs a kebab-case name and some text; its description is optional", () => {
  const ok = createPromptInput.parse({ name: "support-agent", text: "You help." });
  assert.equal(ok.description, "");
  assert.equal(ok.status, "draft");
  assert.equal(createPromptInput.safeParse({ name: "Support Agent", text: "x" }).success, false);
  assert.equal(createPromptInput.safeParse({ name: "support-agent", text: "" }).success, false);
  assert.equal(
    createPromptInput.safeParse({ name: "a", text: "x", status: "archived" }).success,
    false,
  );
});

test("a prompt edit changes at least one field", () => {
  assert.equal(editPromptInput.safeParse({ expectedVersion: 2 }).success, false);
  assert.equal(editPromptInput.safeParse({ expectedVersion: 2, text: "New." }).success, true);
});

test("a model names its provider and model id, and its settings stay in range", () => {
  const ok = createModelInput.parse({
    name: "support-agent",
    provider: "anthropic",
    model: "claude-opus-5-5",
    settings: { temperature: 0.2, maxOutputTokens: 2048, reasoningEffort: "high" },
  });
  assert.deepEqual(ok.settings, {
    temperature: 0.2,
    maxOutputTokens: 2048,
    reasoningEffort: "high",
  });
  const bad = (settings: Record<string, unknown>) =>
    createModelInput.safeParse({ name: "m", provider: "openai", model: "gpt-5.1", settings })
      .success;
  assert.equal(bad({ temperature: 3 }), false);
  assert.equal(bad({ topP: 1.5 }), false);
  assert.equal(bad({ maxOutputTokens: 0 }), false);
  assert.equal(bad({ maxOutputTokens: 1.5 }), false);
  assert.equal(bad({ nested: { a: 1 } }), false);
  assert.equal(bad({ "not a key": 1 }), false);
});

test("a model's provider is a lowercase id and its model id is required", () => {
  const parse = (provider: string, model: string) =>
    createModelInput.safeParse({ name: "m", provider, model }).success;
  assert.equal(parse("anthropic", "claude-haiku-5-5"), true);
  assert.equal(parse("Anthropic", "claude-haiku-5-5"), false);
  assert.equal(parse("openai", ""), false);
});

test("a model edit changes at least one field, and settings may be replaced", () => {
  assert.equal(editModelInput.safeParse({ expectedVersion: 1 }).success, false);
  const parsed = editModelInput.parse({ settings: { temperature: 1 } });
  assert.deepEqual(parsed.settings, { temperature: 1 });
});
