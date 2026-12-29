import assert from "node:assert/strict";
import { test } from "node:test";
import { CLAUDE_EU_PROFILES } from "@/lib/contracts/claude-bedrock";
import { agentCallPricer } from "./price";

const USAGE = {
  inputTokens: 1_000_000,
  outputTokens: 100_000,
  cachedTokens: 400_000,
  cacheWriteTokens: 200_000,
};
const api = agentCallPricer({ provider: "anthropic" });

test("a call through the Claude API costs the list price", () => {
  // 400k at $2, 400k read at $0.10, 200k written at $2.50 and 100k out at $10.
  assert.equal(api("claude-sonnet-5-5", USAGE), 2.34);
});

test("a call through a regional profile costs the regional price", () => {
  for (const area of ["eu", "us"] as const) {
    assert.equal(
      agentCallPricer({ provider: "bedrock", area })("claude-sonnet-5-5", USAGE),
      2.574,
      area,
    );
  }
  // With no area the call goes to the EU profile.
  assert.equal(agentCallPricer({ provider: "bedrock" })("claude-sonnet-5-5", USAGE), 2.574);
});

test("every model with a profile has a regional price, dated or not", () => {
  // A profile without a price would cost 0, and a budget would hold nothing.
  const bedrock = agentCallPricer({ provider: "bedrock", area: "us" });
  for (const model of Object.keys(CLAUDE_EU_PROFILES)) {
    const ratio = bedrock(model, USAGE) / api(model, USAGE);
    assert.ok(Math.abs(ratio - 1.1) < 1e-4, `${model}: ${ratio}`);
    assert.equal(bedrock(`${model}-20260101`, USAGE), bedrock(model, USAGE), model);
  }
});

test("a model without a profile keeps its price, so a reserve is never 0", () => {
  const bedrock = agentCallPricer({ provider: "bedrock", area: "eu" });
  for (const model of ["claude-fable-5-2", "claude-sonnet-5-5-preview"]) {
    assert.ok(api(model, USAGE) > 0, model);
    assert.equal(bedrock(model, USAGE), api(model, USAGE), model);
  }
});
