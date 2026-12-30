import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import { setModelCallSink } from "@/lib/platform/model-call";
import type { ModelContext } from "../index";
import { chatCompletions, resetJsonModes } from "./chat-completions";
import { ModelHttpError } from "./http";

/** The settings `env` resolves to (`web/src/config.ts`). */
const cfg = (env: Record<string, string | undefined> = {}) => resolveConfig({ env });

/** One request the fake server saw. */
interface Seen {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** A server that answers the queued responses in order and records what it was sent. */
function server(...responses: Array<Response | Error>) {
  const seen: Seen[] = [];
  const queue = [...responses];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    seen.push({
      url: String(url),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: JSON.parse(String(init?.body)),
    });
    const next = queue.shift();
    if (!next) throw new Error("the fake server has no answer left");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { seen, fetchImpl };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function completion(
  message: Record<string, unknown>,
  extra: { finish?: string; usage?: unknown; model?: string } = {},
) {
  return json({
    id: "chatcmpl-1",
    model: extra.model ?? "served-model",
    choices: [
      {
        index: 0,
        message: { role: "assistant", ...message },
        finish_reason: extra.finish ?? "stop",
      },
    ],
    ...(extra.usage === null
      ? {}
      : { usage: extra.usage ?? { prompt_tokens: 12, completion_tokens: 3 } }),
  });
}

function sse(...events: unknown[]): Response {
  const text = `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function context(overrides: Partial<ModelContext> = {}): ModelContext {
  return {
    model: "llama-3.3-70b",
    feature: "workflow_label",
    payer: "ratel",
    vendor: { name: "litellm", baseUrl: "http://llm.test/v1", apiKey: "sk-test" },
    config: cfg({}),
    ...overrides,
  };
}

const noSleep = async () => {};
const SCHEMA = { type: "object", properties: { name: { type: "string" } }, required: ["name"] };

function textModel(fetchImpl: typeof fetch, overrides: Partial<ModelContext> = {}) {
  resetJsonModes();
  const model = chatCompletions({ fetch: fetchImpl, sleep: noSleep }).text(context(overrides));
  assert.ok(model);
  return model;
}

function chatModel(fetchImpl: typeof fetch, overrides: Partial<ModelContext> = {}) {
  const model = chatCompletions({ fetch: fetchImpl, sleep: noSleep }).chat?.(
    context({ feature: "eval_gate_replay", ...overrides }),
  );
  assert.ok(model);
  return model;
}

/* - Text ------------------------------------------------------------------- */

test("a plain completion: the request, the answer, the usage", async () => {
  const { seen, fetchImpl } = server(completion({ content: "Hello" }));
  const model = textModel(fetchImpl);
  const reply = await model.complete({ system: "Be brief.", user: "Say hello.", maxTokens: 400 });

  assert.deepEqual(reply, {
    text: "Hello",
    usage: { inputTokens: 12, outputTokens: 3 },
    model: "served-model",
    stop: "end",
  });
  assert.equal(model.provider, "litellm");
  assert.equal(model.model, "llama-3.3-70b");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "http://llm.test/v1/chat/completions");
  assert.equal(seen[0].headers.authorization, "Bearer sk-test");
  assert.equal(seen[0].headers["content-type"], "application/json");
  assert.deepEqual(seen[0].body, {
    model: "llama-3.3-70b",
    messages: [
      { role: "system", content: "Be brief." },
      { role: "user", content: "Say hello." },
    ],
    max_tokens: 400,
  });
});

test("a server without a key gets no authorization header", async () => {
  const { seen, fetchImpl } = server(completion({ content: "ok" }));
  const model = textModel(fetchImpl, {
    vendor: { name: "litellm", baseUrl: "http://localhost:8000/v1" },
  });
  await model.complete({ system: "s", user: "u", maxTokens: 10 });
  assert.equal(seen[0].headers.authorization, undefined);
});

test("a schema is asked for as a non-strict json_schema", async () => {
  const { seen, fetchImpl } = server(completion({ content: '{"name":"x"}' }));
  const reply = await textModel(fetchImpl).complete({
    system: "s",
    user: "u",
    maxTokens: 10,
    schema: SCHEMA,
  });
  assert.deepEqual(JSON.parse(reply.text), { name: "x" });
  assert.deepEqual(seen[0].body.response_format, {
    type: "json_schema",
    json_schema: { name: "answer", schema: SCHEMA, strict: false },
  });
  // The prompt is not touched while the server takes the schema itself.
  assert.deepEqual(seen[0].body.messages, [
    { role: "system", content: "s" },
    { role: "user", content: "u" },
  ]);
});

test("a server that refuses json_schema is asked for a JSON object, then by prompt alone", async () => {
  const refused = () => json({ error: { message: "response_format is not supported" } }, 400);
  const { seen, fetchImpl } = server(
    refused(),
    refused(),
    completion({ content: '{"name":"x"}' }),
    completion({ content: '{"name":"y"}' }),
  );
  const model = textModel(fetchImpl);
  const request = { system: "s", user: "u", maxTokens: 10, schema: SCHEMA };
  const reply = await model.complete(request);
  assert.deepEqual(JSON.parse(reply.text), { name: "x" });

  assert.equal(seen.length, 3);
  assert.equal((seen[0].body.response_format as { type: string }).type, "json_schema");
  assert.deepEqual(seen[1].body.response_format, { type: "json_object" });
  assert.equal(seen[2].body.response_format, undefined);
  for (const sent of [seen[1], seen[2]]) {
    const system = (sent.body.messages as Array<{ content: string }>)[0].content;
    assert.match(system, /^s\n\nAnswer with one JSON object/);
    assert.ok(system.includes(JSON.stringify(SCHEMA)));
  }

  // What worked is remembered for this server and model: no second walk down the ladder.
  await model.complete(request);
  assert.equal(seen.length, 4);
  assert.equal(seen[3].body.response_format, undefined);
});

test("a server that takes a schema and ignores it is asked again in words, and both calls count", async () => {
  const { seen, fetchImpl } = server(
    completion({ content: "Paris is in France." }),
    completion({ content: '{"landmark":"Eiffel Tower"}' }),
    completion({ content: '{"name":"x"}' }),
    completion({ content: '{"name":"y"}' }),
  );
  const model = textModel(fetchImpl);
  const request = { system: "s", user: "u", maxTokens: 10, schema: SCHEMA };
  const reply = await model.complete(request);
  assert.equal(reply.text, '{"name":"x"}');
  // Three calls of 12 and 3 tokens.
  assert.deepEqual(reply.usage, { inputTokens: 36, outputTokens: 9 });
  assert.equal((seen[0].body.response_format as { type: string }).type, "json_schema");
  assert.deepEqual(seen[1].body.response_format, { type: "json_object" });
  assert.equal(seen[2].body.response_format, undefined);

  // One call that missed is not enough to stop asking by schema.
  assert.equal((await model.complete(request)).text, '{"name":"y"}');
  assert.equal(seen.length, 4);
  assert.equal((seen[3].body.response_format as { type: string }).type, "json_schema");
});

test("a 400 that is not about the format, from a server that took a schema, is one request", async () => {
  const tooLong = () =>
    json({ error: { message: "This model's maximum context length is 8192 tokens." } }, 400);
  const { seen, fetchImpl } = server(completion({ content: '{"name":"x"}' }), tooLong());
  const model = textModel(fetchImpl);
  const request = { system: "s", user: "u", maxTokens: 10, schema: SCHEMA };
  await model.complete(request);
  await assert.rejects(
    model.complete(request),
    (error: unknown) =>
      error instanceof ModelHttpError &&
      error.status === 400 &&
      /maximum context length/.test(error.body ?? "") &&
      !/maximum context length/.test(error.message),
  );
  assert.equal(seen.length, 2);
});

test("a 400 about the format still moves a server down, though it took a schema before", async () => {
  const { seen, fetchImpl } = server(
    completion({ content: '{"name":"x"}' }),
    json(
      { error: { message: "response_format json_schema is not supported for this model" } },
      400,
    ),
    completion({ content: '{"name":"y"}' }),
  );
  const model = textModel(fetchImpl);
  const request = { system: "s", user: "u", maxTokens: 10, schema: SCHEMA };
  await model.complete(request);
  assert.equal((await model.complete(request)).text, '{"name":"y"}');
  assert.deepEqual(seen[2].body.response_format, { type: "json_object" });
});

test("a server never heard from is walked down on any 400, since many say no more than that", async () => {
  const { seen, fetchImpl } = server(
    json({ error: "Bad Request" }, 400),
    completion({ content: '{"name":"x"}' }),
  );
  const reply = await textModel(fetchImpl).complete({
    system: "s",
    user: "u",
    maxTokens: 10,
    schema: SCHEMA,
  });
  assert.equal(reply.text, '{"name":"x"}');
  assert.deepEqual(seen[1].body.response_format, { type: "json_object" });
});

test("one answer that misses the schema does not move the server down for good", async () => {
  const { seen, fetchImpl } = server(
    completion({ content: '{"other":"x"}' }),
    completion({ content: '{"name":"x"}' }),
    completion({ content: '{"name":"y"}' }),
    completion({ content: '{"name":"z"}' }),
  );
  const model = textModel(fetchImpl);
  const request = { system: "s", user: "u", maxTokens: 10, schema: SCHEMA };
  for (let call = 0; call < 3; call++) await model.complete(request);
  assert.deepEqual(
    seen.map((sent) => (sent.body.response_format as { type?: string } | undefined)?.type),
    ["json_schema", "json_object", "json_schema", "json_schema"],
  );
});

test("three calls in a row that miss the schema move the server down, and it is remembered", async () => {
  const miss = () => completion({ content: '{"other":"x"}' });
  const fit = () => completion({ content: '{"name":"x"}' });
  const { seen, fetchImpl } = server(miss(), fit(), miss(), fit(), miss(), fit(), fit());
  const model = textModel(fetchImpl);
  const request = { system: "s", user: "u", maxTokens: 10, schema: SCHEMA };
  for (let call = 0; call < 4; call++) await model.complete(request);
  assert.deepEqual(
    seen.map((sent) => (sent.body.response_format as { type?: string } | undefined)?.type),
    [
      "json_schema",
      "json_object",
      "json_schema",
      "json_object",
      "json_schema",
      "json_object",
      // The third miss in a row: the server is asked as it answered from now on.
      "json_object",
    ],
  );
});

test("an answer that fits the schema between two misses starts the count again", async () => {
  const miss = () => completion({ content: '{"other":"x"}' });
  const fit = () => completion({ content: '{"name":"x"}' });
  const { seen, fetchImpl } = server(miss(), fit(), miss(), fit(), fit(), miss(), fit(), fit());
  const model = textModel(fetchImpl);
  const request = { system: "s", user: "u", maxTokens: 10, schema: SCHEMA };
  for (let call = 0; call < 5; call++) await model.complete(request);
  assert.equal(
    (seen.at(-1)?.body.response_format as { type?: string } | undefined)?.type,
    "json_schema",
  );
});

test("an answer cut off, refused, or that never fits is handed back as it is", async () => {
  const ask = (...responses: Response[]) => {
    const { seen, fetchImpl } = server(...responses);
    return textModel(fetchImpl)
      .complete({ system: "s", user: "u", maxTokens: 10, schema: SCHEMA })
      .then((reply) => ({ reply, calls: seen.length }));
  };
  const cut = await ask(completion({ content: '{"na' }, { finish: "length" }));
  assert.deepEqual([cut.reply.stop, cut.calls], ["cut_off", 1]);
  const refused = await ask(completion({ content: "" }, { finish: "content_filter" }));
  assert.deepEqual([refused.reply.stop, refused.calls], ["refused", 1]);
  const never = await ask(
    completion({ content: "no" }),
    completion({ content: "no" }),
    completion({ content: "still no" }),
  );
  assert.deepEqual([never.reply.text, never.calls], ["still no", 3]);
});

test("an answer in a code fence or in words is handed back as its JSON; plain JSON as it was written", async () => {
  for (const [content, text] of [
    ['```json\n{"name":"x"}\n```', '{"name":"x"}'],
    // A fence a server's schema support left open.
    ['```json\n{"name":"x"}', '{"name":"x"}'],
    ['Here it is: {"name":"x"}', '{"name":"x"}'],
    ['{ "name": "x" }\n', '{ "name": "x" }\n'],
  ]) {
    const { seen, fetchImpl } = server(completion({ content }));
    const reply = await textModel(fetchImpl).complete({
      system: "s",
      user: "u",
      maxTokens: 10,
      schema: SCHEMA,
    });
    assert.equal(reply.text, text);
    assert.equal(seen.length, 1);
  }
});

test("thinking written into the answer is taken out of it, streamed or not", async () => {
  const cases: Array<[string, string]> = [
    ["<reasoning>Hmm.</reasoning>Paris.", "Paris."],
    ["<think>\nHmm.\n</think>\n\nParis.", "Paris."],
    ["<reasoning>One</reasoning><reasoning> two.</reasoning>Paris.", "Paris."],
    // Only what comes first is thinking; the same words later are the answer's.
    ["Use <think>tags</think>.", "Use <think>tags</think>."],
    // Cut off while it was still thinking: there is no answer.
    ["<think>Hmm", ""],
  ];
  for (const [content, text] of cases) {
    const plain = await textModel(server(completion({ content })).fetchImpl).complete({
      system: "s",
      user: "u",
      maxTokens: 10,
    });
    assert.equal(plain.text, text);
    const chunks = sse({ choices: [{ delta: { content }, finish_reason: "stop" }] });
    const streamed = await textModel(server(chunks).fetchImpl).complete({
      system: "s",
      user: "u",
      maxTokens: 10,
      longOutput: true,
    });
    assert.equal(streamed.text, text);
  }
});

test("a chat turn's thinking is not its text, and goes back with the turn", async () => {
  const content = "<reasoning>Look it up.</reasoning>";
  const { fetchImpl } = server(
    completion({
      content,
      tool_calls: [
        { id: "c1", type: "function", function: { name: "crm_lookup_customer", arguments: "{}" } },
      ],
    }),
  );
  const reply = await chatModel(fetchImpl).next({
    tools: TOOLS,
    messages: [{ role: "user", text: "go" }],
    maxTokens: 100,
  });
  assert.equal(reply.text, "");
  assert.equal(reply.calls.length, 1);
  const raw = reply.raw[0] as { chatCompletions: { content: string } };
  assert.equal(raw.chatCompletions.content, content);
});

test("a 400 without a schema is the request's own error: thrown, not retried", async () => {
  const { seen, fetchImpl } = server(json({ error: { message: "context too long" } }, 400));
  await assert.rejects(
    textModel(fetchImpl).complete({ system: "s", user: "u", maxTokens: 10 }),
    (error: unknown) => error instanceof ModelHttpError && error.status === 400,
  );
  assert.equal(seen.length, 1);
});

test("a 429 and a 5xx are retried, as many times as asked", async () => {
  const busy = () => json({ error: { message: "busy" } }, 503);
  const first = server(busy(), json({}, 429), completion({ content: "ok" }));
  const reply = await textModel(first.fetchImpl).complete({
    system: "s",
    user: "u",
    maxTokens: 10,
  });
  assert.equal(reply.text, "ok");
  assert.equal(first.seen.length, 3);

  const none = server(busy(), completion({ content: "ok" }));
  await assert.rejects(
    textModel(none.fetchImpl).complete({ system: "s", user: "u", maxTokens: 10, maxRetries: 0 }),
    (error: unknown) => error instanceof ModelHttpError && error.status === 503,
  );
  assert.equal(none.seen.length, 1);
});

test("a network failure is retried too", async () => {
  const { seen, fetchImpl } = server(new TypeError("fetch failed"), completion({ content: "ok" }));
  const reply = await textModel(fetchImpl).complete({ system: "s", user: "u", maxTokens: 10 });
  assert.equal(reply.text, "ok");
  assert.equal(seen.length, 2);
});

test("why it stopped: the length, a filter, a refusal", async () => {
  const cases: Array<[Response, string]> = [
    [completion({ content: "half" }, { finish: "length" }), "cut_off"],
    [completion({ content: "" }, { finish: "content_filter" }), "refused"],
    [completion({ content: null, refusal: "I can't help with that." }), "refused"],
    [completion({ content: "done" }, { finish: "stop" }), "end"],
  ];
  for (const [response, stop] of cases) {
    const reply = await textModel(server(response).fetchImpl).complete({
      system: "s",
      user: "u",
      maxTokens: 10,
    });
    assert.equal(reply.stop, stop);
  }
});

test("cached prompt tokens are a part of input", async () => {
  const { fetchImpl } = server(
    completion(
      { content: "ok" },
      {
        usage: {
          prompt_tokens: 100,
          completion_tokens: 5,
          prompt_tokens_details: { cached_tokens: 80 },
        },
      },
    ),
  );
  const reply = await textModel(fetchImpl).complete({ system: "s", user: "u", maxTokens: 10 });
  assert.deepEqual(reply.usage, { inputTokens: 100, outputTokens: 5, cachedTokens: 80 });
});

test("a reported zero of cached tokens stays a zero, and an absent one stays absent", async () => {
  const usageOf = async (details?: { cached_tokens: number }) => {
    const usage = { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: details };
    const { fetchImpl } = server(completion({ content: "ok" }, { usage }));
    return (await textModel(fetchImpl).complete({ system: "s", user: "u", maxTokens: 10 })).usage;
  };
  assert.deepEqual(await usageOf({ cached_tokens: 0 }), {
    inputTokens: 100,
    outputTokens: 5,
    cachedTokens: 0,
  });
  assert.deepEqual(await usageOf(), { inputTokens: 100, outputTokens: 5 });
});

test("a retry reports a zero of cached tokens only when both answers did", async () => {
  const cachedOf = async (first?: number, second?: number) => {
    const usage = (cached?: number) => ({
      prompt_tokens: 100,
      completion_tokens: 5,
      prompt_tokens_details: cached === undefined ? undefined : { cached_tokens: cached },
    });
    const { fetchImpl } = server(
      completion({ content: "not json" }, { usage: usage(first) }),
      completion({ content: '{"name":"x"}' }, { usage: usage(second) }),
    );
    const request = { system: "s", user: "u", maxTokens: 10, schema: SCHEMA };
    return (await textModel(fetchImpl).complete(request)).usage;
  };
  assert.deepEqual(await cachedOf(undefined, 0), { inputTokens: 200, outputTokens: 10 });
  assert.equal((await cachedOf(0, 0)).cachedTokens, 0);
  assert.equal((await cachedOf(undefined, 80)).cachedTokens, 80);
});

test("a server that reports no usage gets an estimate, so a budget still moves", async () => {
  const { fetchImpl } = server(completion({ content: "twelve chars" }, { usage: null }));
  const reply = await textModel(fetchImpl).complete({
    system: "four",
    user: "four",
    maxTokens: 10,
  });
  assert.deepEqual(reply.usage, { inputTokens: 2, outputTokens: 3 });
});

test("a long answer is streamed, with its usage", async () => {
  const chunk = (delta: unknown, finish: string | null = null) => ({
    model: "served-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  const { seen, fetchImpl } = server(
    sse(
      chunk({ role: "assistant", content: "" }),
      chunk({ content: "Hel" }),
      chunk({ content: "lo" }),
      chunk({}, "stop"),
      { model: "served-model", choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } },
    ),
  );
  const reply = await textModel(fetchImpl).complete({
    system: "s",
    user: "u",
    maxTokens: 64_000,
    longOutput: true,
  });
  assert.deepEqual(reply, {
    text: "Hello",
    usage: { inputTokens: 7, outputTokens: 2 },
    model: "served-model",
    stop: "end",
  });
  assert.equal(seen[0].body.stream, true);
  assert.deepEqual(seen[0].body.stream_options, { include_usage: true });
});

test("a stream dropped before it said why it stopped is an error, not half an answer", async () => {
  const chunk = (delta: unknown) => ({
    model: "served-model",
    choices: [{ index: 0, delta, finish_reason: null }],
  });
  const { fetchImpl } = server(
    sse(chunk({ role: "assistant", content: "" }), chunk({ content: '{"proposals": [' })),
  );
  await assert.rejects(
    textModel(fetchImpl).complete({ system: "s", user: "u", maxTokens: 64_000, longOutput: true }),
    /stream was cut short/,
  );
});

test("an error inside a 200 answer is the call's error, with the status it names", async () => {
  // A gateway answers 200 and puts the upstream's failure in the body.
  const { seen, fetchImpl } = server(
    json({ error: { code: 402, message: "Insufficient credits" }, user_id: "u1" }),
  );
  await assert.rejects(
    textModel(fetchImpl).complete({ system: "s", user: "u", maxTokens: 10 }),
    (error: unknown) =>
      error instanceof ModelHttpError &&
      error.status === 402 &&
      // The gateway's words are kept on `body`, never in the message (ADR-0018 §13).
      /Insufficient/.test(error.body ?? "") &&
      !/Insufficient/.test(error.message),
  );
  assert.equal(seen.length, 1);
});

test("an error inside a 200 answer is retried when its status is one that is", async () => {
  const { seen, fetchImpl } = server(
    json({ error: { code: 502, message: "Upstream is down" } }),
    completion({ content: "ok" }),
  );
  const reply = await textModel(fetchImpl).complete({ system: "s", user: "u", maxTokens: 10 });
  assert.equal(reply.text, "ok");
  assert.equal(seen.length, 2);
});

test("an error with no status of its own counts as the upstream's failure", async () => {
  const { fetchImpl } = server(json({ error: { code: "server_error", message: "boom" } }));
  await assert.rejects(
    textModel(fetchImpl).complete({ system: "s", user: "u", maxTokens: 10, maxRetries: 0 }),
    (error: unknown) => error instanceof ModelHttpError && error.status === 502,
  );
});

test("an error in the middle of a stream is the call's error, not half an answer", async () => {
  const chunk = (delta: unknown, finish: string | null = null) => ({
    model: "served-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  const failed = () =>
    sse(chunk({ role: "assistant", content: "Half" }), {
      error: { code: 429, message: "Rate limited upstream" },
      choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
    });
  const { fetchImpl } = server(failed());
  await assert.rejects(
    textModel(fetchImpl).complete({
      system: "s",
      user: "u",
      maxTokens: 64_000,
      longOutput: true,
      maxRetries: 0,
    }),
    (error: unknown) => error instanceof ModelHttpError && error.status === 429,
  );
  // A stream that only says it ended in an error is one too.
  const bare = server(sse(chunk({ content: "Half" }), chunk({}, "error")));
  await assert.rejects(
    textModel(bare.fetchImpl).complete({
      system: "s",
      user: "u",
      maxTokens: 64_000,
      longOutput: true,
      maxRetries: 0,
    }),
    (error: unknown) => error instanceof ModelHttpError && error.status === 502,
  );
});

test("an answer that has both choices and an error field is still an answer", async () => {
  const { fetchImpl } = server(
    json({
      model: "served-model",
      error: null,
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }),
  );
  assert.equal(
    (await textModel(fetchImpl).complete({ system: "s", user: "u", maxTokens: 10 })).text,
    "ok",
  );
});

test("a dialect that takes xhigh is sent it; the cap is the field the dialect names", async () => {
  resetJsonModes();
  const { seen, fetchImpl } = server(completion({ content: "ok" }));
  const model = chatCompletions({
    fetch: fetchImpl,
    sleep: noSleep,
    dialect: { reasons: () => true, reasoningCap: "max_tokens", xhigh: true },
  }).text(context({ model: "anthropic/claude-opus-5.5" }));
  await model?.complete({ system: "s", user: "u", maxTokens: 10, effort: "xhigh" });
  assert.equal(seen[0].body.reasoning_effort, "xhigh");
  assert.equal(seen[0].body.max_tokens, 4096);
});

test("effort is dropped unless the model is named as a reasoning model", async () => {
  const plain = server(completion({ content: "ok" }));
  await textModel(plain.fetchImpl).complete({
    system: "s",
    user: "u",
    maxTokens: 10,
    effort: "xhigh",
  });
  assert.equal(plain.seen[0].body.reasoning_effort, undefined);
  assert.equal(plain.seen[0].body.max_tokens, 10);

  const reasoning = server(completion({ content: "ok" }), completion({ content: "ok" }));
  const model = textModel(reasoning.fetchImpl, {
    model: "gpt-5.5",
    config: cfg({ MODEL_REASONING_MODELS: "o4, gpt-5" }),
  });
  await model.complete({ system: "s", user: "u", maxTokens: 10, effort: "xhigh" });
  await model.complete({ system: "s", user: "u", maxTokens: 10, effort: "low" });
  // A reasoning model takes `max_completion_tokens`, and `xhigh` is its `high`.
  assert.equal(reasoning.seen[0].body.reasoning_effort, "high");
  assert.equal(reasoning.seen[0].body.max_completion_tokens, 4096);
  assert.equal(reasoning.seen[0].body.max_tokens, undefined);
  assert.equal(reasoning.seen[1].body.reasoning_effort, "low");
});

test("a lone surrogate never reaches the server", async () => {
  const { seen, fetchImpl } = server(completion({ content: "ok" }));
  await textModel(fetchImpl).complete({ system: "s", user: "cut \ud83d", maxTokens: 10 });
  const sent = (seen[0].body.messages as Array<{ content: string }>)[1].content;
  assert.equal(sent, "cut �");
});

test("each call is one spend line, with the feature and the tokens", async () => {
  const lines: Record<string, unknown>[] = [];
  const restore = setModelCallSink({
    info: (fields) => void lines.push(fields),
    warn: (fields) => void lines.push(fields),
  });
  try {
    const { fetchImpl } = server(
      completion({ content: "ok" }),
      json({ error: { message: "no" } }, 401),
    );
    const model = textModel(fetchImpl, { payer: "customer" });
    await model.complete({ system: "s", user: "u", maxTokens: 10 });
    await assert.rejects(model.complete({ system: "s", user: "u", maxTokens: 10 }));
  } finally {
    restore();
  }
  assert.equal(lines.length, 2);
  const { duration_ms: _first, ...ok } = lines[0];
  assert.deepEqual(ok, {
    provider: "litellm",
    model: "llama-3.3-70b",
    feature: "workflow_label",
    payer: "customer",
    organization_id: null,
    project_id: null,
    input_tokens: 12,
    output_tokens: 3,
    outcome: "ok",
    backend: "api",
  });
  assert.equal(lines[1].outcome, "error");
  assert.equal(lines[1].error_type, "ModelHttpError");
});

/* - Chat with tools -------------------------------------------------------- */

const TOOLS = [
  {
    name: "crm.lookup customer",
    description: "Find a customer",
    parameters: { properties: { q: { type: "string" } } },
  },
];

test("a tool call: what is sent, and what comes back", async () => {
  const assistant = {
    content: null,
    tool_calls: [
      {
        id: "call_abc",
        type: "function",
        function: { name: "crm_lookup_customer", arguments: '{"q":"acme"}' },
      },
    ],
  };
  const { seen, fetchImpl } = server(completion(assistant, { finish: "tool_calls" }));
  const reply = await chatModel(fetchImpl).next({
    system: "You are a support agent.",
    tools: TOOLS,
    messages: [{ role: "user", text: "Who is Acme?" }],
    maxTokens: 4096,
  });

  assert.deepEqual(seen[0].body, {
    model: "llama-3.3-70b",
    messages: [
      { role: "system", content: "You are a support agent." },
      { role: "user", content: "Who is Acme?" },
    ],
    max_tokens: 4096,
    temperature: 0,
    tools: [
      {
        type: "function",
        function: {
          // A name the API would refuse is sent in a safe form and mapped back on the answer.
          name: "crm_lookup_customer",
          description: "Find a customer",
          parameters: { type: "object", properties: { q: { type: "string" } } },
        },
      },
    ],
    tool_choice: "auto",
  });
  assert.equal(reply.text, "");
  assert.deepEqual(reply.calls, [
    { id: "call_abc", name: "crm.lookup customer", args: { q: "acme" } },
  ]);
  assert.equal(reply.stop, "end");
  assert.deepEqual(reply.raw, [{ chatCompletions: { role: "assistant", ...assistant } }]);
});

test("the turn it wrote goes back unchanged, with the tool's result after it", async () => {
  const written = {
    role: "assistant",
    content: null,
    reasoning_content: "The user wants Acme.",
    tool_calls: [
      {
        id: "call_abc",
        type: "function",
        function: { name: "crm_lookup_customer", arguments: "{}" },
      },
    ],
  };
  const { seen, fetchImpl } = server(completion({ content: "Acme is a customer." }));
  const reply = await chatModel(fetchImpl).next({
    tools: TOOLS,
    messages: [
      { role: "user", text: "Who is Acme?" },
      {
        role: "assistant",
        text: "",
        calls: [{ id: "call_abc", name: "crm.lookup customer", args: {} }],
        raw: [{ chatCompletions: written }],
      },
      { role: "tool", callId: "call_abc", content: "Acme Inc.", isError: false },
      { role: "tool", callId: "call_def", content: "timeout", isError: true },
    ],
    maxTokens: 100,
  });
  assert.deepEqual(seen[0].body.messages, [
    { role: "user", content: "Who is Acme?" },
    written,
    { role: "tool", tool_call_id: "call_abc", content: "Acme Inc." },
    // A result whose call is not in the conversation is refused as one, so it is told as text.
    { role: "user", content: "Tool result: timeout" },
  ]);
  assert.equal(reply.text, "Acme is a customer.");
  assert.deepEqual(reply.calls, []);
});

test("the reasoning a gateway returns with a tool call goes back with the turn", async () => {
  const details = [{ type: "reasoning.encrypted", data: "signed", id: "r1", index: 0 }];
  const { seen, fetchImpl } = server(
    completion(
      {
        content: null,
        reasoning: "Look Acme up.",
        reasoning_details: details,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "crm_lookup_customer", arguments: "{}" },
          },
        ],
      },
      { finish: "tool_calls" },
    ),
    completion({ content: "Acme is a customer." }),
  );
  const chat = chatModel(fetchImpl);
  const messages = [{ role: "user" as const, text: "Who is Acme?" }];
  const first = await chat.next({ tools: TOOLS, messages, maxTokens: 100 });
  await chat.next({
    tools: TOOLS,
    messages: [
      ...messages,
      { role: "assistant", text: first.text, calls: first.calls, raw: first.raw },
      { role: "tool", callId: "call_1", content: "Acme Inc.", isError: false },
    ],
    maxTokens: 100,
  });
  const sent = seen[1].body.messages as Array<Record<string, unknown>>;
  assert.deepEqual(sent[1].reasoning_details, details);
  assert.equal(sent[1].reasoning, "Look Acme up.");
});

test("a turn another provider wrote is rebuilt from its text and calls", async () => {
  const { seen, fetchImpl } = server(completion({ content: "ok" }));
  await chatModel(fetchImpl).next({
    tools: TOOLS,
    messages: [
      { role: "user", text: "one" },
      { role: "user", text: "two" },
      {
        role: "assistant",
        text: "Looking.",
        calls: [{ id: "toolu_1", name: "crm.lookup customer", args: { q: "acme" } }],
        raw: [{ type: "thinking", thinking: "…", signature: "sig" }],
      },
      { role: "tool", callId: "toolu_1", content: "Acme Inc.", isError: false },
    ],
    maxTokens: 100,
  });
  assert.deepEqual(seen[0].body.messages, [
    // Two asks in a row are one turn: many chat templates need the roles to alternate.
    { role: "user", content: "one\n\ntwo" },
    {
      role: "assistant",
      content: "Looking.",
      tool_calls: [
        {
          id: "toolu_1",
          type: "function",
          function: { name: "crm_lookup_customer", arguments: '{"q":"acme"}' },
        },
      ],
    },
    { role: "tool", tool_call_id: "toolu_1", content: "Acme Inc." },
  ]);
});

test("arguments that are not JSON become no arguments; missing ids get one", async () => {
  const { fetchImpl } = server(
    completion({
      content: "Calling.",
      tool_calls: [
        {
          id: "",
          type: "function",
          function: { name: "crm_lookup_customer", arguments: "{q: acme" },
        },
        { id: "", type: "function", function: { name: "crm_lookup_customer", arguments: '["x"]' } },
      ],
    }),
  );
  const reply = await chatModel(fetchImpl).next({
    tools: TOOLS,
    messages: [{ role: "user", text: "go" }],
    maxTokens: 100,
  });
  assert.deepEqual(reply.calls, [
    { id: "call_1", name: "crm.lookup customer", args: {} },
    { id: "call_2", name: "crm.lookup customer", args: {} },
  ]);
  // The turn that goes back carries the same ids the calls were given.
  const raw = reply.raw[0] as { chatCompletions: { tool_calls: Array<{ id: string }> } };
  assert.deepEqual(
    raw.chatCompletions.tool_calls.map((call) => call.id),
    ["call_1", "call_2"],
  );
});

test("without tools none are offered", async () => {
  const { seen, fetchImpl } = server(completion({ content: "hi" }));
  await chatModel(fetchImpl).next({
    tools: [],
    messages: [{ role: "user", text: "hi" }],
    maxTokens: 10,
  });
  assert.equal(seen[0].body.tools, undefined);
  assert.equal(seen[0].body.tool_choice, undefined);
});

test("a reasoning model is not given a temperature", async () => {
  const { seen, fetchImpl } = server(completion({ content: "hi" }));
  await chatModel(fetchImpl, {
    model: "o4-mini",
    config: cfg({ MODEL_REASONING_MODELS: "o4" }),
  }).next({
    tools: [],
    messages: [{ role: "user", text: "hi" }],
    maxTokens: 10,
    effort: "low",
  });
  assert.equal(seen[0].body.temperature, undefined);
  assert.equal(seen[0].body.reasoning_effort, "low");
  assert.equal(seen[0].body.max_completion_tokens, 4096);
});
