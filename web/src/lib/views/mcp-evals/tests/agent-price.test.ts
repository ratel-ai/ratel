import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { resolveConfig } from "@/config";
import { MODEL_PRICES } from "@/lib/ingest/pricing";
import { agentModelOn } from "../agent/claude";
import { agentCallCost, agentCallMost } from "../agent/price";

const NO_PRICES = resolveConfig({ env: {} });
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test("a reply with cache writes and reads costs the list prices", () => {
  const usage = {
    inputTokens: 1_000_000,
    cacheWriteTokens: 300_000,
    cachedTokens: 600_000,
    outputTokens: 100_000,
  };
  // https://platform.claude.com/docs/en/build-with-claude/prompt-caching (checked 2026-12-29).
  // Fresh 100,000, written 300,000, read 600,000, output 100,000.
  near(agentCallCost("claude-sonnet-5-5", usage, NO_PRICES), 0.2 + 0.75 + 0.06 + 1);
  near(agentCallCost("claude-opus-5-6", usage, NO_PRICES), 0.4 + 1.5 + 0.12 + 2);
  near(agentCallCost("claude-sonnet-5", usage, NO_PRICES), 0.2 + 0.75 + 0.12 + 1);
  // Over 100,000 tokens the whole call has the long rates.
  near(agentCallCost("claude-haiku-5-5", usage, NO_PRICES), 0.05 + 0.1875 + 0.03 + 0.25);
});

test("the price of the deployment comes first, and it bills a cache write as Claude does", () => {
  const config = resolveConfig({
    env: {
      MODEL_PRICES: JSON.stringify({
        "claude-sonnet-5-5": { input: 10, output: 20, cachedInput: 1 },
      }),
    },
  });
  const usage = { inputTokens: 1_000, cacheWriteTokens: 400, cachedTokens: 500, outputTokens: 100 };
  const expected = (100 * 10 + 400 * 12.5 + 500 * 1 + 100 * 20) / 1e6;
  near(agentCallCost("claude-sonnet-5-5", usage, config), expected);
  near(agentCallCost("anthropic/claude-sonnet-5.5", usage, config), expected);
});

test("the most of a call covers each way the provider can count its tokens", () => {
  const own = JSON.stringify({
    "claude-own-1": { input: 3, output: 15 },
    // A read that costs more than a write.
    "claude-own-2": { input: 2, output: 10, cachedInput: 3 },
    "claude-own-3": { input: 0, output: 10, cachedInput: 0.2 },
  });
  const config = resolveConfig({ env: { MODEL_PRICES: own } });
  const claude = Object.keys(MODEL_PRICES).filter((name) => name.startsWith("claude-"));
  assert.ok(claude.length > 10);
  const shares = [0, 0.1, 0.5, 0.9, 1];
  for (const model of [
    ...claude,
    "claude-own-1",
    "claude-own-2",
    "claude-own-3",
    "claude-unknown-9",
  ]) {
    // Both sides of the threshold of the long rates.
    for (const input of [1, 2_333, 99_999, 100_001, 400_000]) {
      const most = agentCallMost(model, input, 8_000, config);
      for (const size of shares) {
        for (const written of shares) {
          for (const read of shares.filter((share) => share + written <= 1)) {
            const inputTokens = Math.floor(input * size);
            const usage = {
              inputTokens,
              cacheWriteTokens: Math.floor(inputTokens * written),
              cachedTokens: Math.floor(inputTokens * read),
              outputTokens: 8_000,
            };
            const cost = agentCallCost(model, usage, config);
            assert.ok(cost <= most, `${model} ${JSON.stringify(usage)}: ${cost} > ${most}`);
          }
        }
      }
    }
  }
});

test("a call on Bedrock pays the regional price one time, by a short name and by a full id", () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 0 };
  for (const model of ["claude-sonnet-5-5", "eu.anthropic.claude-sonnet-5-5"]) {
    const { name, priceFactor } = agentModelOn({
      client: new Anthropic({ apiKey: "x" }),
      model,
      backend: "bedrock",
    });
    near(agentCallCost(name, usage, NO_PRICES) * priceFactor, 2.2);
  }
});
