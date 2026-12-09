import assert from "node:assert/strict";
import { test } from "node:test";
import { guessProvider, PROVIDERS, settingsSummary } from "./providers";

test("a model id names its provider when the family is known", () => {
  assert.equal(guessProvider("claude-opus-5-5"), "anthropic");
  assert.equal(guessProvider("anthropic/claude-haiku-5-5"), "anthropic");
  assert.equal(guessProvider("gpt-5.1"), "openai");
  assert.equal(guessProvider("o4-mini"), "openai");
  assert.equal(guessProvider("gemini-3-pro"), "google");
  assert.equal(guessProvider("mistral-large-3"), "mistral");
  assert.equal(guessProvider("us.anthropic.claude-sonnet-5-5-v1:0"), "bedrock");
  assert.equal(guessProvider("my-finetune"), null);
});

test("every guessed provider is one the form offers", () => {
  const offered = new Set<string>(PROVIDERS.map((provider) => provider.value));
  for (const model of ["claude-x", "gpt-x", "o3", "gemini-x", "mistral-x", "us.anthropic.x"]) {
    const provider = guessProvider(model);
    assert.ok(provider && offered.has(provider), model);
  }
});

test("settings read as a short line, the shared ones first", () => {
  assert.equal(
    settingsSummary({ reasoningEffort: "high", maxOutputTokens: 2048, temperature: 0.2 }),
    "temperature 0.2 · max output 2,048 · reasoningEffort high",
  );
  assert.equal(settingsSummary({}), "Provider defaults");
});
