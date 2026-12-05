import assert from "node:assert/strict";
import { test } from "node:test";
import { addCostSplits, type CostSplit, type CostSplitGroup, splitCost } from "./cost-split";
import { CURRENT_PRICES, costFor, MODEL_PRICES, type PriceBook } from "./pricing";

/**
 * RP-1795: the cost of a model call, split into what it paid for cache reads,
 * cache writes, the rest of the input and the output. The parts add up to the
 * stored cost, and a cache figure that no call reported reads null, not 0.
 */

const SONNET = "claude-sonnet-5"; // input 2, output 10, cachedInput 0.2, cacheWrite 2.5 ($/Mtok)

function group(p: Partial<CostSplitGroup>): CostSplitGroup {
  return {
    model: SONNET,
    inputTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    cacheReadCalls: 0,
    cacheWriteCalls: 0,
    ...p,
  };
}

function total(split: CostSplit): number {
  return (
    (split.cacheReadCost ?? 0) +
    (split.cacheWriteCost ?? 0) +
    split.uncachedInputCost +
    split.outputCost +
    split.unsplitCost
  );
}

test("a call with cache reads and writes splits at the model's own rates", () => {
  const usage = {
    input_tokens: 1_000_000,
    cached_tokens: 600_000,
    cache_write_tokens: 100_000,
    output_tokens: 100_000,
  };
  const cost = costFor(SONNET, usage) ?? 0;
  const split = splitCost(
    group({
      inputTokens: 1_000_000,
      cachedTokens: 600_000,
      cacheWriteTokens: 100_000,
      outputTokens: 100_000,
      costUsd: cost,
      cacheReadCalls: 1,
      cacheWriteCalls: 1,
    }),
    CURRENT_PRICES,
  );
  assert.ok(Math.abs((split.cacheReadCost ?? 0) - 0.12) < 1e-9, "600k at $0.2/M");
  assert.ok(Math.abs((split.cacheWriteCost ?? 0) - 0.25) < 1e-9, "100k at $2.5/M");
  assert.ok(Math.abs(split.uncachedInputCost - 0.6) < 1e-9, "300k at $2/M");
  assert.ok(Math.abs(split.outputCost - 1) < 1e-9, "100k at $10/M");
  assert.equal(split.unsplitCost, 0);
  assert.ok(Math.abs(total(split) - cost) < 1e-9);
});

test("a call with no cache fields reads cache as not reported (null), not 0", () => {
  const cost = costFor(SONNET, { input_tokens: 1_000, output_tokens: 500 }) ?? 0;
  const split = splitCost(
    group({ inputTokens: 1_000, outputTokens: 500, costUsd: cost }),
    CURRENT_PRICES,
  );
  assert.equal(split.cacheReadCost, null);
  assert.equal(split.cacheWriteCost, null);
  assert.ok(Math.abs(split.uncachedInputCost + split.outputCost - cost) < 1e-9);
});

test("a stored cost the current rates do not give (long context, a re-price) is split pro rata", () => {
  const split = splitCost(
    group({
      inputTokens: 1_000,
      cachedTokens: 500,
      outputTokens: 100,
      costUsd: 1,
      cacheReadCalls: 1,
    }),
    CURRENT_PRICES,
  );
  assert.ok(Math.abs(total(split) - 1) < 1e-9);
  assert.equal(split.unsplitCost, 0);
  assert.ok((split.cacheReadCost ?? 0) > 0);
});

test("a cost with no price in the book (the emitter's own cost) is unsplit", () => {
  const split = splitCost(
    group({ model: "mystery-model-9", inputTokens: 1_000, costUsd: 0.4 }),
    CURRENT_PRICES,
  );
  assert.equal(split.unsplitCost, 0.4);
  assert.equal(split.uncachedInputCost + split.outputCost, 0);
});

test("a project's own price splits a model the built-in table does not know", () => {
  const book: PriceBook = { overrides: { "in-house": { input: 1, output: 4, cachedInput: 0.1 } } };
  const split = splitCost(
    group({ model: "in-house", inputTokens: 2_000_000, outputTokens: 0, costUsd: 2 }),
    book,
  );
  assert.equal(split.unsplitCost, 0);
  assert.ok(Math.abs(split.uncachedInputCost - 2) < 1e-9);
});

test("adding splits keeps a cache figure null only when both sides are null", () => {
  const reported: CostSplit = {
    cacheReadCost: 0.1,
    cacheWriteCost: null,
    uncachedInputCost: 1,
    outputCost: 2,
    unsplitCost: 0,
  };
  const silent: CostSplit = {
    cacheReadCost: null,
    cacheWriteCost: null,
    uncachedInputCost: 3,
    outputCost: 4,
    unsplitCost: 0.5,
  };
  assert.deepEqual(addCostSplits(reported, silent), {
    cacheReadCost: 0.1,
    cacheWriteCost: null,
    uncachedInputCost: 4,
    outputCost: 6,
    unsplitCost: 0.5,
  });
});

/** A seeded PRNG, so the property runs the same cases each time. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

test("property: the parts always add up to the stored cost", () => {
  const random = seeded(1795);
  const models = [...Object.keys(MODEL_PRICES), "mystery-model-9", null];
  for (let i = 0; i < 2_000; i++) {
    const inputTokens = Math.floor(random() * 3_000_000);
    const cachedTokens = Math.floor(random() * inputTokens * 1.2);
    const cacheWriteTokens = Math.floor(random() * inputTokens * 0.5);
    const outputTokens = Math.floor(random() * 200_000);
    const costUsd = random() < 0.1 ? 0 : random() * 50;
    const g = group({
      model: models[Math.floor(random() * models.length)] ?? null,
      inputTokens,
      cachedTokens,
      cacheWriteTokens,
      outputTokens,
      costUsd,
      cacheReadCalls: random() < 0.5 ? 1 : 0,
      cacheWriteCalls: random() < 0.5 ? 1 : 0,
    });
    const split = splitCost(g, CURRENT_PRICES);
    assert.ok(Math.abs(total(split) - costUsd) < 1e-6, JSON.stringify(g));
    for (const part of Object.values(split)) assert.ok(part === null || part >= 0);
  }
});

test("the sender's cost of a call with no tokens stays unsplit, also next to calls with tokens", () => {
  // One call: 1,000 input and 100 output tokens at the book's rates. One more: no tokens, $0.50.
  const priced = costFor(SONNET, { input_tokens: 1_000, output_tokens: 100 }) ?? 0;
  const split = splitCost(
    group({
      inputTokens: 1_000,
      outputTokens: 100,
      costUsd: priced + 0.5,
      tokenlessCostUsd: 0.5,
    }),
    CURRENT_PRICES,
  );
  assert.ok(Math.abs(split.unsplitCost - 0.5) < 1e-9, `unsplit ${split.unsplitCost}`);
  assert.ok(Math.abs(split.uncachedInputCost + split.outputCost - priced) < 1e-9);
  assert.ok(Math.abs(total(split) - (priced + 0.5)) < 1e-9);
});
