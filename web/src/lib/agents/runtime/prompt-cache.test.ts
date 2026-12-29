import assert from "node:assert/strict";
import { test } from "node:test";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import {
  generateText,
  isStepCount,
  jsonSchema,
  type LanguageModel,
  type ModelMessage,
  tool,
} from "ai";
import type { AgentModelConfig } from "@/lib/agents/config";
import { aiSdkAgentModel } from "./model";
import { agentCallPricer } from "./price";

/** The price of a call through the Claude API. */
const agentCallCostUsd = agentCallPricer({ provider: "anthropic" });

/**
 * The prompt cache of an agent run, on the bodies that the two real providers send and with
 * answers in the shape that each API gives. No call leaves the process.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Body = { [key: string]: Json };
type Provider = {
  name: string;
  /** A model whose requests land in `bodies` and that plays `answers` in order. */
  model(bodies: Body[], answers: Body[]): LanguageModel;
  /** An answer that calls the tool `calls` times (0: a text), with its usage. */
  answer(calls: number, usage: { fresh: number; read: number; written: number }): Body;
};

const MODEL = "claude-sonnet-5-5";
const CONFIG: AgentModelConfig = {
  provider: "anthropic",
  apiKey: "test",
  cheapModel: "claude-haiku-5-5",
  strongModel: MODEL,
};

function replay(bodies: Body[], answers: Body[]): typeof fetch {
  return async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Body);
    return Response.json(answers.shift());
  };
}

const ids = (calls: number) => Array.from({ length: calls }, (_, i) => `call_${i}`);

const PROVIDERS: Provider[] = [
  {
    name: "Claude API",
    model: (bodies, answers) =>
      createAnthropic({ apiKey: "test", fetch: replay(bodies, answers) })(MODEL),
    answer: (calls, usage) => ({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: MODEL,
      content: calls
        ? ids(calls).map((id) => ({ type: "tool_use", id, name: "look", input: { q: id } }))
        : [{ type: "text", text: "Done." }],
      stop_reason: calls ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: {
        input_tokens: usage.fresh,
        cache_read_input_tokens: usage.read,
        cache_creation_input_tokens: usage.written,
        output_tokens: 10,
      },
    }),
  },
  {
    name: "Bedrock",
    model: (bodies, answers) =>
      createAmazonBedrock({
        region: "eu-central-1",
        apiKey: "test",
        fetch: replay(bodies, answers),
      })(`eu.anthropic.${MODEL}`),
    answer: (calls, usage) => ({
      metrics: { latencyMs: 1 },
      output: {
        message: {
          role: "assistant",
          content: calls
            ? ids(calls).map((id) => ({
                toolUse: { toolUseId: id, name: "look", input: { q: id } },
              }))
            : [{ text: "Done." }],
        },
      },
      stopReason: calls ? "tool_use" : "end_turn",
      usage: {
        inputTokens: usage.fresh,
        cacheReadInputTokens: usage.read,
        cacheWriteInputTokens: usage.written,
        outputTokens: 10,
        totalTokens: usage.fresh + usage.read + usage.written + 10,
      },
    }),
  },
];

const tools = {
  look: tool({
    description: "Look",
    inputSchema: jsonSchema<{ q: string }>({
      type: "object",
      properties: { q: { type: "string" } },
    }),
    execute: async ({ q }) => ({ found: q }),
  }),
};
const SYSTEM = "You are the agent.";
const NO_USAGE = { fresh: 1, read: 0, written: 0 };

/** A run of `calls.length` steps, as the run loop drives it: each step appends its messages. */
async function run(provider: Provider, calls: number[], start: ModelMessage[]) {
  const bodies: Body[] = [];
  const model = provider.model(
    bodies,
    calls.map((count) => provider.answer(count, NO_USAGE)),
  );
  const agent = aiSdkAgentModel(CONFIG, () => model);
  const conversation = [...start];
  const asked: ModelMessage[][] = [];
  for (const _ of calls) {
    asked.push([...conversation]);
    const step = await agent.step({
      model: MODEL,
      system: SYSTEM,
      messages: conversation,
      tools,
      maxOutputTokens: 4096,
    });
    conversation.push(...step.responseMessages);
  }
  return { bodies, asked, conversation };
}

/** The body without its cache markers. */
function unmarked(value: Json): Json {
  if (Array.isArray(value)) {
    return value.filter((item) => !isCachePoint(item)).map(unmarked);
  }
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "cache_control")
      .map(([key, item]) => [key, unmarked(item)]),
  );
}

function isCachePoint(value: Json): boolean {
  return value !== null && typeof value === "object" && "cachePoint" in value;
}

/**
 * What each marker caches: the whole request up to it, in the order that Claude reads it (tools,
 * system, messages), as one text per marker.
 */
function cachedPrefixes(body: Body): string[] {
  const prefixes: string[] = [];
  let read = JSON.stringify(body.tools ?? body.toolConfig ?? null);
  const messages = body.messages as { role: string; content: Json[] }[];
  const blocks = [
    ...(body.system as Json[]).map((block) => ({ role: "system", block })),
    ...messages.flatMap(({ role, content }) => content.map((block) => ({ role, block }))),
  ];
  for (const { role, block } of blocks) {
    if (!isCachePoint(block)) read += `\n${role} ${JSON.stringify(unmarked(block))}`;
    if (isCachePoint(block) || JSON.stringify(block).includes('"cache_control"')) {
      prefixes.push(read);
    }
  }
  return prefixes;
}

const START: ModelMessage[] = [
  { role: "user", content: "earlier question" },
  { role: "assistant", content: "earlier answer" },
  { role: "user", content: "which traces failed today?" },
];

for (const provider of PROVIDERS) {
  test(`${provider.name}: each step reads all that the step before it wrote, within the marker limit`, async () => {
    // 25 calls in one step: more blocks than the 20 that Claude looks back from a marker.
    const { bodies } = await run(provider, [1, 25, 1, 2, 1, 1, 0], START);

    for (const [index, body] of bodies.entries()) {
      const prefixes = cachedPrefixes(body);
      assert.ok(prefixes.length >= 1 && prefixes.length <= 4, `${prefixes.length} markers`);
      const before = bodies[index - 1];
      if (!before) continue;
      const written = cachedPrefixes(before).at(-1);
      assert.ok(written && prefixes.includes(written), `step ${index + 1} marks what was written`);
    }
    // The last marker is the end of the request: the next step finds everything.
    const last = bodies.at(-1) as Body;
    const all = cachedPrefixes(last).at(-1) ?? "";
    assert.ok(all.includes("earlier question") && all.endsWith(lastBlockOf(last)));
    assert.ok(all.includes('"look"') && all.includes(SYSTEM), "the tools and the system prompt");
  });

  test(`${provider.name}: without its markers, the request is the one of a call with no cache`, async () => {
    const { bodies, asked, conversation } = await run(provider, [1, 3, 0], START);

    for (const [index, messages] of asked.entries()) {
      const plain: Body[] = [];
      await generateText({
        model: provider.model(plain, [provider.answer(0, NO_USAGE)]),
        system: SYSTEM,
        messages,
        tools,
        maxOutputTokens: 4096,
        stopWhen: isStepCount(1),
      });
      assert.deepEqual(unmarked(bodies[index] ?? null), plain[0]);
    }
    assert.equal(JSON.stringify(conversation).includes("ephemeral"), false, "no marker stays");
  });

  test(`${provider.name}: a call with no tools has no next step, so it writes no cache`, async () => {
    const bodies: Body[] = [];
    const model = provider.model(bodies, [provider.answer(0, NO_USAGE)]);
    await aiSdkAgentModel(CONFIG, () => model).step({
      model: MODEL,
      system: SYSTEM,
      messages: START,
      tools: {},
      maxOutputTokens: 4096,
    });
    assert.deepEqual(cachedPrefixes(bodies[0] as Body), []);
  });

  test(`${provider.name}: input counts the read and the written tokens once, each at its price`, async () => {
    const million = { fresh: 1_000_000, read: 4_000_000, written: 2_000_000 };
    const model = provider.model([], [provider.answer(0, million)]);
    const { usage } = await aiSdkAgentModel(CONFIG, () => model).step({
      model: MODEL,
      system: SYSTEM,
      messages: START,
      tools,
      maxOutputTokens: 4096,
    });
    assert.deepEqual(usage, {
      inputTokens: 7_000_000,
      outputTokens: 10,
      cachedTokens: 4_000_000,
      cacheWriteTokens: 2_000_000,
    });
    // 1M at $2, 4M read at $0.10, 2M written at $2.50, and 10 tokens out at $10.
    assert.equal(agentCallCostUsd(MODEL, usage), 7.4001);
  });
}

test("a model that only the budget rates name still has a price", () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 0 };
  assert.equal(agentCallCostUsd("claude-sonnet-5-5-preview", usage), 2);
  // The budget rates of this model have no write rate: a write is still 1.25 times the input.
  const written = { ...usage, cacheWriteTokens: 1_000_000 };
  assert.equal(agentCallCostUsd("claude-sonnet-5-5-preview", written), 2.5);
  assert.equal(agentCallCostUsd("claude-sonnet-5-6", written), 2.5);
  assert.equal(agentCallCostUsd("no-such-model", usage), 0);
});

function lastBlockOf(body: Body): string {
  const messages = body.messages as { content: Json[] }[];
  const block = messages.at(-1)?.content.findLast((item) => !isCachePoint(item));
  return JSON.stringify(unmarked(block ?? null));
}
