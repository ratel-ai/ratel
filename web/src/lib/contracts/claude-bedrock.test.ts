import assert from "node:assert/strict";
import { test } from "node:test";
import { CLAUDE_BEDROCK_REGION, claudeEuProfile } from "./claude-bedrock";

test("claudeEuProfile gives the EU profile of a known model", () => {
  assert.equal(claudeEuProfile("claude-sonnet-4-6"), "eu.anthropic.claude-sonnet-4-6");
});

test("claudeEuProfile removes a dated snapshot suffix", () => {
  assert.equal(
    claudeEuProfile("claude-haiku-4-5-20251001"),
    "eu.anthropic.claude-haiku-4-5-20251001-v1:0",
  );
});

test("claudeEuProfile gives null for a model with no EU profile", () => {
  assert.equal(claudeEuProfile("claude-fable-5-2"), null);
  assert.equal(claudeEuProfile("toString"), null);
});

test("the Region is in the EU", () => {
  assert.equal(CLAUDE_BEDROCK_REGION, "eu-central-1");
});
