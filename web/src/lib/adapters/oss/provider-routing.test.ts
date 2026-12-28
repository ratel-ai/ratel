import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { resolveConfig } from "@/config";
import { providerRoutingContract } from "@/lib/contracts/provider-routing.contract";
import {
  anthropicBackend,
  anthropicClient,
  anthropicConfigured,
  servingBackend,
} from "@/lib/readings/anthropic/client";
import { preferredDecisionEngine, resolveDecisionEngine } from "@/lib/readings/decisions/engine";
import { createOssProviderRouting } from "./provider-routing";

const ORG_A = "00000000-0000-4000-8000-0000000000a1";
const ORG_B = "00000000-0000-4000-8000-0000000000b2";

providerRoutingContract("open-source adapter", () =>
  createOssProviderRouting(() =>
    resolveConfig({ env: { DECISION_PROVIDER: "typesafe", ANTHROPIC_BACKEND: "bedrock" } }),
  ),
);

/** Each value of one setting the matrix tries; undefined leaves it unset. */
const DECISION_SETTINGS: Record<string, readonly (string | undefined)[]> = {
  DECISION_PROVIDER: [
    undefined,
    "openai",
    "OpenAI",
    "typesafe",
    "levanto",
    "google",
    "custom",
    "sage",
  ],
  DECISION_ENGINE: [undefined, "openai", "other"],
};

/** The keys and addresses of the decision vendors, as sets a deployment may have. */
const DECISION_KEYS: readonly Record<string, string>[] = [
  {},
  { OPENAI_API_KEY: "sk-openai", OPENAI_BASE_URL: "https://gw.example/v1" },
  { TYPESAFE_API_KEY: "ts-1", SAGE_API_KEY: "sage-1", GEMINI_API_KEY: "gem-1" },
  {
    DECISION_API_KEY: "own-1",
    DECISION_BASE_URL: "https://decide.example",
    DECISION_MODEL: "own-model",
  },
];

const CLAUDE_SETTINGS: Record<string, readonly (string | undefined)[]> = {
  ANTHROPIC_BACKEND: [undefined, "bedrock", "vertex"],
  ANTHROPIC_API_KEY: [undefined, "sk-ant-1"],
  AWS_BEARER_TOKEN_BEDROCK: [undefined, "bearer-1"],
};

/** Every combination of the settings' values, as environments. */
function combinations(
  settings: Record<string, readonly (string | undefined)[]>,
): Record<string, string>[] {
  let envs: Record<string, string>[] = [{}];
  for (const [name, values] of Object.entries(settings)) {
    envs = envs.flatMap((env) =>
      values.map((value) => (value === undefined ? { ...env } : { ...env, [name]: value })),
    );
  }
  return envs;
}

/** What a Claude client is, comparable across two calls: none, the API's, or Bedrock's. */
function clientKind(client: unknown): "none" | "api" | "bedrock" {
  if (client === null) return "none";
  return client instanceof Anthropic ? "api" : "bedrock";
}

const ENVS = combinations(DECISION_SETTINGS).flatMap((decisions) =>
  DECISION_KEYS.flatMap((keys) =>
    combinations(CLAUDE_SETTINGS).map((claude) => ({ ...decisions, ...keys, ...claude })),
  ),
);

test("for each setting of the matrix, every organization gets the providers the configuration gave before", async () => {
  assert.ok(ENVS.length > 500, `the matrix has ${ENVS.length} environments`);
  for (const env of ENVS) {
    const config = resolveConfig({ env });
    const routing = createOssProviderRouting(() => config);
    const label = JSON.stringify(env);
    for (const organizationId of [ORG_A, ORG_B]) {
      const routed = await routing.forOrganization(organizationId);

      assert.equal(routed.decisions, preferredDecisionEngine(config), label);
      assert.deepEqual(
        resolveDecisionEngine(config, routed.decisions),
        resolveDecisionEngine(config),
        label,
      );

      assert.equal(anthropicConfigured(config, routed.claude), anthropicConfigured(config), label);
      const before = clientKind(anthropicClient({}, config));
      assert.equal(clientKind(anthropicClient({}, config, routed.claude)), before, label);
      if (before !== "none") {
        assert.equal(servingBackend(config, routed.claude), anthropicBackend(config), label);
      }
    }
  }
});
