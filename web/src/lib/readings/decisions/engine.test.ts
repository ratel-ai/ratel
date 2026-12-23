import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import {
  decisionEngineConfigured,
  preferredDecisionEngine,
  resolveDecisionEngine,
  usdPerInputToken,
} from "./engine";
import { OPENAI_DEFAULT_BASE_URL, OPENAI_USD_PER_INPUT_TOKEN } from "./openai";

/** The settings `env` resolves to (`web/src/config.ts`). */
const cfg = (env: Record<string, string> = {}) => resolveConfig({ env });

test("openai is the only engine and resolves from its key", () => {
  assert.equal(preferredDecisionEngine(cfg()), "openai");
  assert.deepEqual(resolveDecisionEngine(cfg({ OPENAI_API_KEY: "sk-1" })), {
    name: "openai",
    apiKey: "sk-1",
    baseUrl: OPENAI_DEFAULT_BASE_URL,
  });
  assert.equal(decisionEngineConfigured(cfg({ OPENAI_API_KEY: "sk-1" })), true);
});

test("without a key no engine runs", () => {
  assert.equal(resolveDecisionEngine(cfg()), null);
  assert.equal(decisionEngineConfigured(cfg()), false);
});

test("a placeholder seed is not a key", () => {
  assert.equal(resolveDecisionEngine(cfg({ OPENAI_API_KEY: " REPLACE_ME " })), null);
  assert.equal(resolveDecisionEngine(cfg({ OPENAI_API_KEY: "  " })), null);
  assert.equal(resolveDecisionEngine(cfg({ OPENAI_API_KEY: " sk-1 " }))?.apiKey, "sk-1");
  assert.equal(resolveDecisionEngine(cfg({ OPENAI_API_KEY: "REPLACE_ME" })), null);
});

test("another engine name is ignored in this edition", () => {
  assert.equal(preferredDecisionEngine(cfg({ DECISION_ENGINE: "other" })), "openai");
  assert.equal(
    resolveDecisionEngine(cfg({ DECISION_ENGINE: "other", OPENAI_API_KEY: "sk-1" }))?.name,
    "openai",
  );
});

test("a private gateway overrides the base url", () => {
  assert.equal(
    resolveDecisionEngine(cfg({ OPENAI_API_KEY: "sk-1", OPENAI_BASE_URL: "https://gw.example/v1" }))
      ?.baseUrl,
    "https://gw.example/v1",
  );
});

test("the token budget prices at the engine's list price", () => {
  assert.equal(usdPerInputToken("openai"), OPENAI_USD_PER_INPUT_TOKEN);
});

test("a vendor named for an organization is reached with its own key, address and model only", () => {
  const config = cfg({
    DECISION_PROVIDER: "custom",
    DECISION_API_KEY: "own-1",
    DECISION_BASE_URL: "https://decide.internal",
    DECISION_MODEL: "own-model",
    TYPESAFE_API_KEY: "ts-1",
  });
  assert.deepEqual(resolveDecisionEngine(config, "typesafe"), {
    name: "typesafe",
    apiKey: "ts-1",
    baseUrl: "https://api.typesafe.ai",
    model: "jev-1.14.0",
  });
  assert.equal(resolveDecisionEngine(config, "custom")?.apiKey, "own-1");
  assert.equal(resolveDecisionEngine(config, null), null);
  assert.equal(decisionEngineConfigured(config, "levanto"), false);
});
