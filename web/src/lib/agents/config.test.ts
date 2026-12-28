import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import { AGENT_MODEL_DEFAULTS, agentModelConfig, agentModelNotice } from "./config";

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
    area: "eu",
    apiKey: undefined,
    cheapModel: AGENT_MODEL_DEFAULTS.cheap,
    strongModel: AGENT_MODEL_DEFAULTS.strong,
  });
});

test("an organization on Bedrock US runs its agents on the US profiles, and ANTHROPIC_BACKEND=bedrock-us does for every run", () => {
  const routed = agentModelConfig(
    resolveConfig({ env: { ANTHROPIC_API_KEY: "sk-test" } }),
    "bedrock-us",
  );
  assert.equal(routed?.provider, "bedrock");
  assert.equal(routed?.area, "us");
  assert.equal(routed?.apiKey, undefined);
  const configured = agentModelConfig(resolveConfig({ env: { ANTHROPIC_BACKEND: "bedrock-us" } }));
  assert.equal(configured?.area, "us");
  assert.equal(agentModelNotice(resolveConfig({ env: { ANTHROPIC_BACKEND: "bedrock-us" } })), null);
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

// The Agent page says before the first message what the agent needs, rather than failing the run.

test("with a model, the Agent page shows no notice", () => {
  assert.equal(agentModelNotice(resolveConfig({ env: { ANTHROPIC_API_KEY: "sk-test" } })), null);
  assert.equal(agentModelNotice(resolveConfig({ env: { ANTHROPIC_BACKEND: "bedrock" } })), null);
});

test("with no model, the notice names a Claude key or Bedrock", () => {
  const notice = agentModelNotice(resolveConfig());
  assert.ok(notice);
  assert.equal(notice.title, "The agent has no model");
  const text = notice.lines.join(" ");
  assert.match(text, /ANTHROPIC_API_KEY/);
  assert.match(text, /ANTHROPIC_BACKEND=bedrock/);
  assert.match(text, /Other MODEL_PROVIDER vendors do not run the agent\./);
});

test("a MODEL_PROVIDER vendor alone does not run the agent, and the notice says so", () => {
  const notice = agentModelNotice(
    resolveConfig({ env: { MODEL_PROVIDER: "openai", OPENAI_API_KEY: "sk-openai" } }),
  );
  assert.ok(notice);
  assert.match(
    notice.lines.join(" "),
    /MODEL_PROVIDER=openai runs the other features\. It does not run the agent\./,
  );
});

test("the notice names what stops Bedrock or the API", () => {
  const bearer = agentModelNotice(
    resolveConfig({
      env: { ANTHROPIC_BACKEND: "bedrock", AWS_BEARER_TOKEN_BEDROCK: "bedrock-secret" },
    }),
  );
  assert.ok(bearer);
  assert.match(bearer.lines.join(" "), /AWS_BEARER_TOKEN_BEDROCK/);
  assert.doesNotMatch(bearer.lines.join(" "), /bedrock-secret/, "the token is never shown");

  const vertex = agentModelNotice(
    resolveConfig({ env: { ANTHROPIC_BACKEND: "vertex", ANTHROPIC_API_KEY: "sk-test" } }),
  );
  assert.ok(vertex);
  assert.match(vertex.lines.join(" "), /ANTHROPIC_BACKEND=vertex/);
  assert.doesNotMatch(vertex.lines.join(" "), /sk-test/, "the key is never shown");
});
