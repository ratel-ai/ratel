import assert from "node:assert/strict";
import { test } from "node:test";
import { promptCacheUse } from "@/lib/synthesis/dashboard";

/** RC-382: the share of the window's input tokens served from the prompt cache. */

const totals = (
  cachedTokens: number,
  inputTokens: number,
  reportedInputTokens = inputTokens,
  reported = reportedInputTokens > 0,
) => ({
  cachedTokens,
  inputTokens,
  reportedInputTokens,
  reported,
});

test("the rate is cached over the input of the calls that reported their cache use", () => {
  assert.deepEqual(promptCacheUse(totals(900, 1_050)), {
    kind: "rate",
    rate: 900 / 1_050,
    partial: false,
  });
  assert.deepEqual(promptCacheUse(totals(400, 2_000, 500)), {
    kind: "rate",
    rate: 0.8,
    partial: true,
  });
});

test("a reported 0 is 0%; no report at all is not", () => {
  assert.deepEqual(promptCacheUse(totals(0, 1_000)), { kind: "rate", rate: 0, partial: false });
  assert.deepEqual(promptCacheUse(totals(0, 1_000, 0)), { kind: "not_reported" });
});

test("no input, or too little of it reported, says nothing", () => {
  assert.equal(promptCacheUse(totals(0, 0)), null);
  assert.equal(promptCacheUse(null), null);
  assert.equal(promptCacheUse(totals(40, 1_000, 49)), null);
  assert.equal(promptCacheUse(totals(0, 1_000, 0, true)), null, "reported, but without its input");
});

test("the rate never passes 1, even if a row reports more cached than input", () => {
  assert.deepEqual(promptCacheUse(totals(1_200, 1_000)), { kind: "rate", rate: 1, partial: false });
});
