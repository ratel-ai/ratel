import assert from "node:assert/strict";
import { test } from "node:test";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { jsonSchema, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { AgentModelConfig } from "@/lib/agents/config";
import { aiSdkAgentModel, bedrockTarget, DECIDE_MAX_OUTPUT_TOKENS, NOT_RUN_TEXT } from "./model";

const CONFIG: AgentModelConfig = {
  provider: "anthropic",
  apiKey: "sk-test",
  cheapModel: "claude-haiku-5-5",
  strongModel: "claude-sonnet-5-5",
};

function usage(input: number, output: number, cacheRead = 0) {
  return {
    inputTokens: { total: input, noCache: input - cacheRead, cacheRead, cacheWrite: 0 },
    outputTokens: { total: output, text: output, reasoning: 0 },
  };
}

test("one step over the AI SDK runs the tool the model asked for and reports its usage", async () => {
  const mock = new MockLanguageModelV4({
    doGenerate: {
      content: [
        {
          type: "tool-call",
          toolCallId: "c1",
          toolName: "invoke_tool",
          input: JSON.stringify({ toolId: "list_traces", args: {} }),
        },
      ],
      finishReason: { unified: "tool-calls", raw: "tool_use" },
      usage: usage(120, 30, 20),
      warnings: [],
    },
  });
  const calls: unknown[] = [];
  const tools = {
    invoke_tool: tool({
      description: "Invoke",
      inputSchema: jsonSchema<{ toolId: string }>({
        type: "object",
        properties: { toolId: { type: "string" } },
      }),
      execute: async (input: unknown) => {
        calls.push(input);
        return { ok: true, data: [] };
      },
    }),
  };

  const step = await aiSdkAgentModel(CONFIG, () => mock).step({
    model: "claude-sonnet-5-5",
    system: "system",
    messages: [{ role: "user", content: "which traces failed today?" }],
    tools,
    maxOutputTokens: 4096,
  });

  assert.deepEqual(calls, [{ toolId: "list_traces", args: {} }]);
  assert.equal(step.finished, false);
  assert.deepEqual(step.toolCalls, [
    {
      toolCallId: "c1",
      toolName: "invoke_tool",
      input: { toolId: "list_traces", args: {} },
      output: { ok: true, data: [] },
    },
  ]);
  assert.deepEqual(step.usage, {
    inputTokens: 120,
    outputTokens: 30,
    cachedTokens: 20,
    cacheWriteTokens: 0,
  });
  assert.deepEqual(
    step.responseMessages.map((m) => m.role),
    ["assistant", "tool"],
  );
  assert.equal(mock.doGenerateCalls.length, 1, "one model call per step");
  // The output cap reaches the provider: the run's worst-case reservation counts on it.
  assert.equal(mock.doGenerateCalls[0]?.maxOutputTokens, 4096);
});

test("tool calls of an answer that was cut off come back as errors, and the next step runs", async () => {
  const call = (toolCallId: string, input: string) => ({
    type: "tool-call" as const,
    toolCallId,
    toolName: "invoke_tool",
    input,
  });
  const cutOff = {
    // The cap cut the last call in the middle of its input: the SDK answers that one itself.
    content: [call("c1", "{}"), call("c2", "{}"), call("c3", '{"toolId":')],
    finishReason: { unified: "length" as const, raw: "max_tokens" },
    usage: usage(120, 4096),
    warnings: [],
  };
  const done = {
    content: [{ type: "text" as const, text: "Done." }],
    finishReason: { unified: "stop" as const, raw: "end_turn" },
    usage: usage(150, 10),
    warnings: [],
  };
  const mock = new MockLanguageModelV4({ doGenerate: [cutOff, done] });
  let ran = 0;
  const tools = {
    invoke_tool: tool({
      description: "Invoke",
      inputSchema: jsonSchema({ type: "object" }),
      execute: async () => {
        ran += 1;
        return { ok: true };
      },
    }),
  };
  const model = aiSdkAgentModel(CONFIG, () => mock);
  const input = { model: "claude-sonnet-5-5", system: "system", tools, maxOutputTokens: 4096 };
  const question = { role: "user" as const, content: "check every trace" };

  const step = await model.step({ ...input, messages: [question] });

  assert.equal(ran, 0, "the SDK runs no tool of a cut-off answer");
  assert.equal(step.finished, false);
  assert.deepEqual(
    step.toolCalls.map((c) => [c.toolCallId, c.error]),
    [
      ["c1", true],
      ["c2", true],
      ["c3", true],
    ],
  );
  assert.deepEqual(step.toolCalls[0]?.output, { isError: true, message: NOT_RUN_TEXT });
  const results = step.responseMessages.flatMap((m) =>
    m.role === "tool" ? m.content.flatMap((p) => (p.type === "tool-result" ? [p] : [])) : [],
  );
  assert.deepEqual(results.map((r) => r.toolCallId).sort(), ["c1", "c2", "c3"], "one result each");
  assert.deepEqual(results.find((r) => r.toolCallId === "c1")?.output, {
    type: "error-text",
    value: NOT_RUN_TEXT,
  });

  const next = await model.step({ ...input, messages: [question, ...step.responseMessages] });
  assert.equal(next.text, "Done.");
});

test("a text answer finishes the turn", async () => {
  const mock = new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text: "One trace failed." }],
      finishReason: { unified: "stop", raw: "end_turn" },
      usage: usage(50, 10),
      warnings: [],
    },
  });
  const step = await aiSdkAgentModel(CONFIG, () => mock).step({
    model: "claude-sonnet-5-5",
    system: "system",
    messages: [{ role: "user", content: "hi" }],
    tools: {},
    maxOutputTokens: 4096,
  });
  assert.equal(step.finished, true);
  assert.equal(step.text, "One trace failed.");
});

test("decide reads steer or queue from the cheap model's answer", async () => {
  const answer = (text: string) =>
    new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: "text", text }],
        finishReason: { unified: "stop", raw: "end_turn" },
        usage: usage(30, 1),
        warnings: [],
      },
    });
  const input = {
    model: "claude-haiku-5-5",
    work: "failed traces",
    message: "only checkout",
    maxOutputTokens: 16,
  };
  assert.equal(
    (await aiSdkAgentModel(CONFIG, () => answer("steer")).decide(input)).decision,
    "steer",
  );
  assert.equal(
    (await aiSdkAgentModel(CONFIG, () => answer("Queue")).decide(input)).decision,
    "queue",
  );
  // An answer that explains itself: the word it starts with is the decision.
  const explained = "queue\n\nA separate request: it does not steer the work in progress.";
  assert.equal(
    (await aiSdkAgentModel(CONFIG, () => answer(explained)).decide(input)).decision,
    "queue",
  );
});

test("an answer without a whole decision queues the message and warns with the reason of the stop", async () => {
  const thought = { type: "reasoning" as const, text: "The member corrects the work" };
  const text = (value: string) => ({ type: "text" as const, text: value });
  const cases = [
    { content: [thought], unified: "length" as const, raw: "max_tokens" },
    { content: [thought, text("steer")], unified: "length" as const, raw: "max_tokens" },
    { content: [], unified: "stop" as const, raw: "end_turn" },
    { content: [text("I cannot tell.")], unified: "stop" as const, raw: "end_turn" },
    { content: [], unified: "content-filter" as const, raw: "refusal" },
  ];
  for (const { content, unified, raw } of cases) {
    const warned: unknown[][] = [];
    const mock = new MockLanguageModelV4({
      doGenerate: {
        content,
        finishReason: { unified, raw },
        usage: usage(30, 16),
        warnings: [],
      },
    });
    const { decision } = await aiSdkAgentModel(
      CONFIG,
      () => mock,
      (...line) => warned.push(line),
    ).decide({
      model: "claude-haiku-5-5",
      work: "failed traces of a private customer",
      message: "only the secret checkout",
      maxOutputTokens: 16,
    });
    assert.equal(decision, "queue");
    assert.equal(warned.length, 1);
    assert.deepEqual(warned[0]?.[1], {
      model: "claude-haiku-5-5",
      stop_reason: raw,
      output_tokens: 16,
      max_output_tokens: 16,
    });
    // Neither what the member wrote nor what the model said about it.
    assert.doesNotMatch(JSON.stringify(warned), /secret|private|corrects|cannot tell/);
  }
});

test("a decision warns about nothing", async () => {
  const warned: unknown[] = [];
  const mock = new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text: "queue" }],
      finishReason: { unified: "stop", raw: "end_turn" },
      usage: usage(30, 1),
      warnings: [],
    },
  });
  await aiSdkAgentModel(
    CONFIG,
    () => mock,
    (...line) => warned.push(line),
  ).decide({ model: "claude-haiku-5-5", work: "w", message: "m", maxOutputTokens: 16 });
  assert.deepEqual(warned, []);
});

test("a decision turns thinking off only where Claude accepts it, on both providers", async () => {
  /** The thinking and effort settings, and the cap, of the request that `decide` sends. */
  const sent = async (id: string, provider: "anthropic" | "bedrock") => {
    const bodies: Record<string, never>[] = [];
    const send: typeof fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 400 });
    };
    const model =
      provider === "anthropic"
        ? createAnthropic({ apiKey: "test", fetch: send })(id)
        : createAmazonBedrock({ region: "eu-central-1", apiKey: "test", fetch: send })(
            `eu.anthropic.${id}`,
          );
    await assert.rejects(
      aiSdkAgentModel(CONFIG, () => model).decide({
        model: id,
        work: "w",
        message: "m",
        maxOutputTokens: DECIDE_MAX_OUTPUT_TOKENS,
      }),
    );
    const body = bodies[0] as {
      max_tokens?: number;
      thinking?: unknown;
      output_config?: unknown;
      inferenceConfig?: { maxTokens: number };
      additionalModelRequestFields?: { thinking?: unknown; output_config?: unknown };
    };
    const fields = provider === "anthropic" ? body : (body.additionalModelRequestFields ?? {});
    return {
      thinking: fields.thinking,
      effort: fields.output_config,
      cap: body.max_tokens ?? body.inferenceConfig?.maxTokens,
    };
  };
  // https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration
  const accepts = [
    "claude-haiku-5-5",
    "claude-haiku-4-5",
    "claude-haiku-4-5-20251001",
    "claude-sonnet-5",
    "claude-opus-5",
  ];
  // `disabled` is a 400 on these. They think, so the cap must have room for it.
  const rejects = ["claude-sonnet-5-5", "claude-sonnet-5-6", "claude-opus-5-5", "claude-opus-5-6"];
  for (const provider of ["anthropic", "bedrock"] as const) {
    for (const id of accepts) {
      assert.deepEqual((await sent(id, provider)).thinking, { type: "disabled" }, id);
    }
    for (const id of rejects) {
      const { thinking, effort, cap } = await sent(id, provider);
      assert.deepEqual([thinking, effort], [undefined, undefined], `${provider} ${id}`);
      assert.ok((cap ?? 0) >= 1024, `${provider} ${id}: room to think, ${cap}`);
    }
  }
});

test("a Bedrock run signs in its geography's Region and calls that geography's profile", () => {
  const base = { ...CONFIG, provider: "bedrock" as const, apiKey: undefined };
  assert.deepEqual(bedrockTarget({ ...base, area: "eu" }, "claude-sonnet-5-5"), {
    region: "eu-central-1",
    modelId: "eu.anthropic.claude-sonnet-5-5",
  });
  assert.deepEqual(bedrockTarget({ ...base, area: "us" }, "claude-sonnet-5-5"), {
    region: "us-east-1",
    modelId: "us.anthropic.claude-sonnet-5-5",
  });
});
