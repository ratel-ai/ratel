import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bedrockAreaOf,
  bedrockRegionOf,
  CLAUDE_BEDROCK_REGION,
  CLAUDE_BEDROCK_US_REGION,
  CLAUDE_EU_PROFILES,
  CLAUDE_US_PROFILES,
  claudeBedrockProfile,
  claudeEuProfile,
  claudeUsProfile,
} from "./claude-bedrock";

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

test("claudeUsProfile gives the US profile of each model that has an EU one", () => {
  assert.equal(claudeUsProfile("claude-sonnet-5-5"), "us.anthropic.claude-sonnet-5-5");
  assert.equal(
    claudeUsProfile("claude-haiku-4-5-20251001"),
    "us.anthropic.claude-haiku-4-5-20251001-v1:0",
  );
  assert.deepEqual(Object.keys(CLAUDE_US_PROFILES), Object.keys(CLAUDE_EU_PROFILES));
});

test("claudeUsProfile gives null for a model with no geography profile", () => {
  assert.equal(claudeUsProfile("claude-fable-5-2"), null);
  assert.equal(claudeUsProfile("toString"), null);
});

test("each Bedrock backend has its area's Region and profiles; the API has none", () => {
  assert.equal(CLAUDE_BEDROCK_US_REGION, "us-east-1");
  assert.deepEqual(bedrockAreaOf("bedrock"), "eu");
  assert.deepEqual(bedrockAreaOf("bedrock-us"), "us");
  assert.equal(bedrockAreaOf("api"), null);
  assert.equal(bedrockRegionOf("eu"), "eu-central-1");
  assert.equal(bedrockRegionOf("us"), "us-east-1");
  assert.equal(claudeBedrockProfile("claude-opus-5-5", "eu"), "eu.anthropic.claude-opus-5-5");
  assert.equal(claudeBedrockProfile("claude-opus-5-5", "us"), "us.anthropic.claude-opus-5-5");
});
