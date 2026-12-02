import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type AgentKeyProfile,
  type CodeAgentProfile,
  chooseLinks,
  LINK_THRESHOLD,
  scorePair,
} from "./score";

const agent = (over: Partial<CodeAgentProfile> = {}): CodeAgentProfile => ({
  id: "a1",
  name: "Support",
  folder: "agents/support",
  model: null,
  tools: [],
  prompts: [],
  ...over,
});

const key = (over: Partial<AgentKeyProfile> = {}): AgentKeyProfile => ({
  agentKey: "other",
  models: [],
  tools: [],
  prompts: [],
  ...over,
});

describe("scorePair", () => {
  test("a name match links, by the exact or the normalized name or folder", () => {
    for (const agentKey of ["Support", "support", "support-agent", "SupportBot"]) {
      const { score, source } = scorePair(agent(), key({ agentKey }));
      assert.equal(source, "name", agentKey);
      assert.ok(score >= LINK_THRESHOLD, agentKey);
    }
    assert.equal(scorePair(agent({ name: "x" }), key({ agentKey: "support" })).source, "name");
  });

  test("the same tools alone link, with source tools", () => {
    const tools = ["refund_order", "lookup_order", "docs"];
    assert.deepEqual(scorePair(agent({ name: "x", folder: "y", tools }), key({ tools })), {
      score: 0.6,
      source: "tools",
    });
  });

  test("a model match alone stays under the threshold", () => {
    const { score, source } = scorePair(
      agent({ name: "x", model: "gpt-5.1" }),
      key({ models: ["openai/gpt-5.1-2025-11-13"] }),
    );
    assert.equal(source, "model");
    assert.ok(score < LINK_THRESHOLD);
  });

  test("tools, model and prompt add up", () => {
    const { score } = scorePair(
      agent({
        name: "x",
        model: "gpt-5.1",
        tools: ["refund_order", "lookup_order"],
        prompts: ["You help customers with their orders."],
      }),
      key({
        models: ["gpt-5.1"],
        tools: ["refund_order", "lookup_order", "escalate"],
        prompts: ["You help customers with their orders. Be brief."],
      }),
    );
    assert.ok(score > 0.6 && score < 1, String(score));
  });
});

describe("chooseLinks", () => {
  test("two agents with similar tools each get the key that matches them best", () => {
    const agents = [
      agent({ id: "a", name: "x", folder: "x", tools: ["search", "refund", "lookup"] }),
      agent({ id: "b", name: "y", folder: "y", tools: ["search", "refund", "escalate"] }),
    ];
    const keys = [
      key({ agentKey: "k1", tools: ["search", "refund", "escalate"] }),
      key({ agentKey: "k2", tools: ["search", "refund", "lookup"] }),
    ];
    assert.deepEqual(
      chooseLinks(agents, keys).map((link) => [link.codeAgentId, link.agentKey, link.source]),
      [
        ["a", "k2", "tools"],
        ["b", "k1", "tools"],
      ],
    );
  });

  test("no link under the threshold", () => {
    const agents = [agent({ name: "x", folder: "x", model: "gpt-5.1", tools: ["a", "b", "c"] })];
    const keys = [key({ agentKey: "k", models: ["gpt-5.1"], tools: ["a", "x", "y", "z"] })];
    assert.deepEqual(chooseLinks(agents, keys), []);
  });

  test("a key a manual link holds is never chosen", () => {
    assert.deepEqual(
      chooseLinks([agent()], [key({ agentKey: "support" })], new Set(["support"])),
      [],
    );
  });
});
