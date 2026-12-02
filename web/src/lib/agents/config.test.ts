import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import { AGENT_MODEL_DEFAULTS, agentModelConfig } from "./config";

test("with an API key and no backend, the agents use the Anthropic API and the default models", () => {
  const config = resolveConfig({ env: { ANTHROPIC_API_KEY: "sk-test" } });
  assert.deepEqual(agentModelConfig(config), {
    provider: "anthropic",
    apiKey: "sk-test",
    cheapModel: AGENT_MODEL_DEFAULTS.cheap,
    strongModel: AGENT_MODEL_DEFAULTS.strong,
  });
});

test("AGENTS_CHEAP_MODEL and AGENTS_STRONG_MODEL override the default models", () => {
  const config = resolveConfig({
    env: {
      ANTHROPIC_API_KEY: "sk-test",
      AGENTS_CHEAP_MODEL: " claude-haiku-4-5 ",
      AGENTS_STRONG_MODEL: "claude-opus-5-5",
    },
  });
  const models = agentModelConfig(config);
  assert.equal(models?.cheapModel, "claude-haiku-4-5");
  assert.equal(models?.strongModel, "claude-opus-5-5");
});

test("ANTHROPIC_BACKEND=bedrock selects Bedrock and never reads the API key", () => {
  const config = resolveConfig({
    env: { ANTHROPIC_BACKEND: "bedrock", ANTHROPIC_API_KEY: "sk-test" },
  });
  assert.deepEqual(agentModelConfig(config), {
    provider: "bedrock",
    apiKey: undefined,
    cheapModel: AGENT_MODEL_DEFAULTS.cheap,
    strongModel: AGENT_MODEL_DEFAULTS.strong,
  });
});

test("with no key and no backend, the agents have no model", () => {
  assert.equal(agentModelConfig(resolveConfig()), null);
});

test("an unknown backend or a Bedrock bearer token gives no model, as the Claude client does", () => {
  assert.equal(
    agentModelConfig(
      resolveConfig({ env: { ANTHROPIC_BACKEND: "vertex", ANTHROPIC_API_KEY: "sk-test" } }),
    ),
    null,
  );
  assert.equal(
    agentModelConfig(
      resolveConfig({ env: { ANTHROPIC_BACKEND: "bedrock", AWS_BEARER_TOKEN_BEDROCK: "t" } }),
    ),
    null,
  );
});
