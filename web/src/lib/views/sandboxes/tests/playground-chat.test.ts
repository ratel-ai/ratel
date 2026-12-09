import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunRow } from "../page-model";
import {
  composerKindOf,
  earlierTurnsOf,
  paramsPrompt,
  replyTextOf,
  replyViewOf,
  type TurnRun,
  traceCompareHref,
  turnDiff,
  turnInputOf,
} from "../playground-chat";

type Result = NonNullable<RunRow["result"]>;

function run(
  overrides: Omit<Partial<RunRow>, "result"> & { result?: Partial<Result> } = {},
): RunRow {
  const { result, ...rest } = overrides;
  const base: RunRow = {
    runId: "r1",
    versionId: "v1",
    status: "completed",
    reason: null,
    errorCode: null,
    input: "hi",
    params: {},
    logs: null,
    traceId: "a".repeat(32),
    createdAt: "2026-12-03T10:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    result: null,
  };
  const full: Result | null =
    result === undefined
      ? null
      : {
          v: 1,
          runId: "r1",
          status: "completed",
          output: "hello",
          toolCalls: [],
          usage: { durationMs: 1000 },
          traceId: "a".repeat(32),
          ...result,
        };
  return { ...base, ...rest, result: full };
}

test("the composer is plain text for a string example, a field for a message object, else JSON", () => {
  assert.deepEqual(composerKindOf("Where is my order?"), { kind: "text" });
  assert.deepEqual(composerKindOf({ message: "Where?", locale: "en" }), {
    kind: "field",
    field: "message",
  });
  assert.deepEqual(composerKindOf({ prompt: "Hi" }), { kind: "field", field: "prompt" });
  assert.deepEqual(composerKindOf({ items: [1, 2] }), { kind: "json" });
  assert.deepEqual(composerKindOf(null), { kind: "text" });
});

test("the first turn sends the input as the example shapes it", () => {
  assert.deepEqual(turnInputOf("Where?", "Track 42", []), { ok: true, value: "Track 42" });
  assert.deepEqual(turnInputOf({ message: "x", locale: "en" }, "Track 42", []), {
    ok: true,
    value: { message: "Track 42", locale: "en" },
  });
  assert.deepEqual(turnInputOf({ items: [] }, '{"items":[3]}', []), {
    ok: true,
    value: { items: [3] },
  });
  assert.deepEqual(turnInputOf({ items: [] }, "not json", []), {
    ok: false,
    error: "The input must be JSON.",
  });
});

test("a later turn carries the earlier turns as messages, as an eval case does", () => {
  const earlier = [
    { role: "user" as const, text: "Hi" },
    { role: "assistant" as const, text: "Hello" },
  ];
  const messages = [
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello" },
  ];
  assert.deepEqual(turnInputOf("x", "Track 42", earlier), {
    ok: true,
    value: { value: "Track 42", messages },
  });
  assert.deepEqual(turnInputOf({ message: "x" }, "Track 42", earlier), {
    ok: true,
    value: { message: "Track 42", messages },
  });
});

test("the reply of a run is its output text, its JSON, or nothing while it has none", () => {
  assert.equal(replyTextOf(run({ result: { output: "Done" } })), "Done");
  assert.equal(replyTextOf(run({ result: { output: { a: 1 } } })), '{\n  "a": 1\n}');
  assert.equal(replyTextOf(run({ status: "running" })), null);
  assert.equal(
    replyTextOf(
      run({ status: "failed", result: { status: "failed", error: { type: "x", message: "y" } } }),
    ),
    null,
  );
});

test("the earlier turns of a lane keep the completed turns only, user then assistant", () => {
  const turns: TurnRun[] = [
    { text: "Hi", run: run({ result: { output: "Hello" } }) },
    { text: "Broken", run: run({ status: "failed", result: { status: "failed" } }) },
    { text: "Pending", run: run({ status: "running" }) },
    { text: "Bye", run: run({ result: { output: "Ciao" } }) },
  ];
  assert.deepEqual(earlierTurnsOf(turns), [
    { role: "user", text: "Hi" },
    { role: "assistant", text: "Hello" },
    { role: "user", text: "Bye" },
    { role: "assistant", text: "Ciao" },
  ]);
});

test("the diff of a turn compares duration, cost, tokens, the tool calls in order and the output", () => {
  const call = (name: string) => ({ name, arguments: {}, source: "fake" as const });
  const a = run({
    traceId: "a".repeat(32),
    result: {
      output: "Order 42 ships today.",
      toolCalls: [call("lookup_order"), call("send_email")],
      usage: { durationMs: 2000, costUsd: 0.01, inputTokens: 100, outputTokens: 20 },
    },
  });
  const b = run({
    traceId: "b".repeat(32),
    result: {
      output: "Order 42 ships today.",
      toolCalls: [call("lookup_order"), call("refund_order"), call("send_email")],
      usage: { durationMs: 3000, costUsd: 0.02, inputTokens: 150, outputTokens: 10 },
    },
  });
  const diff = turnDiff(a, b);
  assert.deepEqual(diff.metrics, [
    { label: "Duration", a: 2000, b: 3000, unit: "ms", better: "lower" },
    { label: "Cost", a: 0.01, b: 0.02, unit: "usd", better: "lower" },
    { label: "Tokens in", a: 100, b: 150, unit: "count", better: "lower" },
    { label: "Tokens out", a: 20, b: 10, unit: "count", better: "lower" },
    { label: "Tool calls", a: 2, b: 3, unit: "count", better: null },
  ]);
  assert.deepEqual(diff.tools, [
    { name: "lookup_order", in: "both" },
    { name: "refund_order", in: "b" },
    { name: "send_email", in: "both" },
  ]);
  assert.equal(diff.sameOutput, true);
});

test("a metric that a run does not report is null", () => {
  const diff = turnDiff(run({ result: { usage: { durationMs: 5 } } }), run({ status: "running" }));
  assert.deepEqual(diff.metrics[0], {
    label: "Duration",
    a: 5,
    b: null,
    unit: "ms",
    better: "lower",
  });
  assert.deepEqual(diff.metrics[1], {
    label: "Cost",
    a: null,
    b: null,
    unit: "usd",
    better: "lower",
  });
  assert.equal(diff.sameOutput, false);
});

test("two traces of a turn open the trace comparison; a missing or equal trace has none", () => {
  const a = run({ traceId: "a".repeat(32) });
  const b = run({ traceId: "b".repeat(32) });
  assert.equal(
    traceCompareHref("p1", a, b),
    `/project/p1/traces/compare?a=${"a".repeat(32)}&b=${"b".repeat(32)}`,
  );
  assert.equal(traceCompareHref("p1", a, run({ traceId: null })), null);
  assert.equal(traceCompareHref("p1", a, a), null);
});

test("a reply shows the text field of an object output and its image links; the rest is raw", () => {
  const output = {
    reply: "Three takes on the logo.",
    images: [
      { url: "https://cdn.example/a.jpg" },
      { url: "https://cdn.example/b.png?w=2" },
      { url: "https://cdn.example/doc.pdf" },
    ],
  };
  assert.deepEqual(replyViewOf(output), {
    text: "Three takes on the logo.",
    images: ["https://cdn.example/a.jpg", "https://cdn.example/b.png?w=2"],
    raw: true,
  });
  assert.deepEqual(replyViewOf("Plain answer"), { text: "Plain answer", images: [], raw: false });
  assert.deepEqual(replyViewOf({ total: 3 }), { text: null, images: [], raw: true });
  assert.deepEqual(replyViewOf({ answer: "Yes" }), { text: "Yes", images: [], raw: true });
});

test("the prompt that adds params says it comes from Ratel, asks which settings before it changes anything, and ends with a push", () => {
  const prompt = paramsPrompt("otto");
  assert.match(prompt, /^This prompt comes from Ratel\./);
  assert.match(prompt, /sandbox `otto`/);
  assert.match(prompt, /`ratel\.yaml` whose `name` is `otto`/);
  // The person chooses the params: the agent proposes, asks, and waits.
  assert.match(prompt, /^## Ask me first$/m);
  assert.match(prompt, /Change nothing until I answer\./);
  // The shape of a param, with an example.
  assert.match(prompt, /^params:$/m);
  assert.match(prompt, /type: enum/);
  // Where the agent reads the values, and what a run without params does.
  assert.match(prompt, /`params` object of the run request/);
  assert.match(prompt, /POST \/ratel\/run/);
  assert.match(prompt, /what the agent does today/);
  assert.match(prompt, /`npx @ratel-ai\/cli doctor`/);
  assert.match(prompt, /`npx @ratel-ai\/cli push`/);
  assert.match(prompt, /^## Done when$/m);
  // A sandbox name never breaks out of its quotes.
  assert.doesNotMatch(paramsPrompt("a`b"), /`a`b`/);
});
