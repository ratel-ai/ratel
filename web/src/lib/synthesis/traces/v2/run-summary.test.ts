import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPayloadContent } from "@/lib/synthesis/traces/payload-content";
import { buildRunSummary, MAX_SUMMARY_STEPS, preview, type RunSpan, runAsk } from "./run-summary";

const T0 = Date.parse("2026-09-03T10:43:35.413Z");

function span(overrides: Partial<RunSpan> & { spanId: string; at?: number }): RunSpan {
  const startedAt = new Date(T0 + (overrides.at ?? 0));
  const durationMs = overrides.durationMs ?? 10;
  return {
    parentSpanId: "root",
    name: "step",
    spanClass: "other",
    operationName: null,
    model: null,
    startedAt,
    endedAt: new Date(startedAt.getTime() + durationMs),
    durationMs,
    statusCode: 1,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    searchQuery: null,
    searchTarget: null,
    searchHitCount: null,
    attributes: {},
    ...overrides,
  };
}

const root = span({
  spanId: "root",
  parentSpanId: null,
  name: "agent.run",
  operationName: "agent.run",
  durationMs: 2772,
});

test("steps read in start order: model calls, tool calls and searches, each with its duration", () => {
  const summary = buildRunSummary([
    span({
      spanId: "s3",
      at: 2731,
      spanClass: "ratel_search",
      name: "capabilities.search",
      searchQuery: "create a migration",
      searchHitCount: 5,
      durationMs: 41,
    }),
    root,
    span({
      spanId: "s2",
      at: 0,
      spanClass: "llm_call",
      name: "chat",
      model: "gpt-5",
      inputTokens: 5144,
      outputTokens: 1707,
      costUsd: "0.029930",
      durationMs: 2731,
    }),
    span({ spanId: "s4", at: 2800, spanClass: "tool", name: "tool.ripgrep", durationMs: 181 }),
    span({ spanId: "s5", at: 2810, name: "cache.lookup" }),
  ]);
  assert.deepEqual(
    summary.steps.map((step) => [
      step.label,
      step.title,
      step.offsetMs,
      step.durationMs,
      step.detail,
    ]),
    [
      ["Model call", "gpt-5", 0, 2731, "6,851\u00a0tokens"],
      ["Search", "“create a migration”", 2731, 41, "5 results"],
      ["Tool call", "ripgrep", 2800, 181, null],
    ],
    "a plain step that went fine stays out of the story",
  );
  assert.equal(summary.status, "completed");
  assert.equal(summary.totals.tokens, 6851);
  assert.equal(summary.totals.costUsd, 0.02993);
  assert.equal(summary.totals.spanCount, 5);
  assert.equal(summary.totals.durationMs, 2981, "the run spans its first start to its last end");
  assert.equal(summary.title, "agent.run", "no captured ask: the root names the run");
  assert.equal(summary.contentCaptured, false);
});

test("failures are marked on their step with the error type, and any failure fails the run", () => {
  const summary = buildRunSummary([
    root,
    span({
      spanId: "s2",
      spanClass: "llm_call",
      name: "chat",
      model: "gpt-5",
      statusCode: 2,
      attributes: { "error.type": "upstream_timeout" },
    }),
    span({ spanId: "s3", at: 5, name: "db.write", statusCode: 2 }),
  ]);
  assert.equal(summary.status, "failed");
  assert.deepEqual(
    summary.steps.map((step) => [step.label, step.failed, step.errorType]),
    [
      ["Model call", true, "upstream_timeout"],
      ["Step", true, null],
    ],
    "a failed plain step joins the story",
  );
  assert.equal(summary.runError, null, "a step carries the failure");
});

test("a run whose top-level span has not arrived is incomplete, never completed", () => {
  const inFlight = buildRunSummary([
    span({ spanId: "s2", spanClass: "llm_call", name: "chat", model: "gpt-5" }),
    span({ spanId: "s3", at: 5, spanClass: "tool", name: "tool.ripgrep" }),
  ]);
  assert.equal(inFlight.status, "incomplete");
  assert.equal(inFlight.steps.length, 2, "the steps so far still read in order");
  const failing = buildRunSummary([
    span({ spanId: "s2", spanClass: "llm_call", name: "chat", statusCode: 2 }),
  ]);
  assert.equal(failing.status, "failed", "a failed step is a failure even before the run ends");
});

const agentUnderHttp = span({
  spanId: "agent",
  parentSpanId: "http",
  name: "ai.streamText",
  at: 20,
  durationMs: 500,
});
const search = span({ spanId: "search", parentSpanId: "http", name: "ratel.search", at: 0 });
const call = span({ spanId: "call", parentSpanId: "agent", spanClass: "llm_call", at: 30 });

test("a run under a span that was not received names that span", () => {
  const missing = (spans: RunSpan[]) => buildRunSummary(spans).missingParent;
  assert.deepEqual(missing([call, search, agentUnderHttp]), {
    spanId: "http",
    firstSpanName: "ratel.search",
  });
  assert.equal(missing([root, call]), undefined, "a run with its top-level span misses nothing");
});

test("with missingParentRuns, the agent's own span ends a run whose parent was not received", () => {
  const status = (spans: RunSpan[], missingParentRuns = true, unifiedRunStatus = false) =>
    buildRunSummary(spans, undefined, null, { missingParentRuns, unifiedRunStatus }).status;
  const invoke = { ...agentUnderHttp, name: "chat bot" };
  invoke.attributes = { "gen_ai.operation.name": "invoke_agent" };
  const failed = { ...agentUnderHttp, attributes: { "ratel.run.outcome": "error" } };
  for (const unified of [false, true]) {
    assert.equal(status([search, agentUnderHttp, call], true, unified), "completed");
    assert.equal(status([search, invoke, call], true, unified), "completed");
    assert.equal(status([search, agentUnderHttp, call], false, unified), "incomplete");
    assert.equal(status([call], true, unified), "incomplete", "only children: no guess");
  }
  assert.equal(
    status([search, failed, call], true, true),
    "failed",
    "the agent's word, not the search's",
  );
  // A sub-agent ends before the tool that called it and before the run above that tool.
  const subAgent = span({ spanId: "sub", parentSpanId: "tool", name: "ai.generateText", at: 60 });
  assert.equal(status([call, subAgent]), "incomplete", "a sub-agent does not end the run above it");
});

test("a run that failed at the root alone says so once", () => {
  const summary = buildRunSummary([
    { ...root, statusCode: 2, attributes: { "error.type": "cancelled" } },
    span({ spanId: "s2", spanClass: "llm_call", name: "chat" }),
  ]);
  assert.equal(summary.status, "failed");
  assert.equal(summary.runError, "cancelled");
  assert.equal(summary.steps.length, 1);
});

test("the ask is the last user message into the first model call, the answer the last reply", () => {
  const first = span({
    spanId: "s2",
    spanClass: "llm_call",
    name: "chat",
    attributes: {
      "gen_ai.input.messages": JSON.stringify([
        { role: "user", parts: [{ type: "text", content: "an earlier question" }] },
        { role: "assistant", parts: [{ type: "text", content: "an earlier answer" }] },
        { role: "user", parts: [{ type: "text", content: "Where is order 1234?" }] },
      ]),
    },
  });
  const second = span({
    spanId: "s3",
    at: 50,
    spanClass: "llm_call",
    name: "chat",
    attributes: {
      "gen_ai.output.messages": JSON.stringify([
        {
          role: "assistant",
          parts: [{ type: "text", content: "It shipped yesterday." }],
          finish_reason: "stop",
        },
      ]),
    },
  });
  const summary = buildRunSummary([root, second, first]);
  assert.equal(summary.ask, "Where is order 1234?");
  assert.equal(summary.title, "Where is order 1234?");
  assert.equal(summary.answer, "It shipped yesterday.");
  assert.equal(summary.contentCaptured, true);
  assert.equal(runAsk([root]), null);
});

test("long runs list the first steps and count the rest", () => {
  const steps = Array.from({ length: 5 }, (_, index) =>
    span({ spanId: `t${index}`, at: index, spanClass: "tool", name: `tool.t${index}` }),
  );
  const summary = buildRunSummary([root, ...steps], 3);
  assert.equal(summary.steps.length, 3);
  assert.equal(summary.hiddenStepCount, 2);
});

test("previews collapse whitespace and cut at a word", () => {
  assert.equal(preview("  hello\n\n world  "), "hello world");
  assert.equal(preview("one two three four five", 16), "one two three…");
  assert.equal(preview(""), null);
});

test("spans without content take the ask, the answer and the content from the trace's payload", () => {
  const spans = [
    root,
    span({ spanId: "s1", at: 1, spanClass: "llm_call", name: "chat", model: "gpt-5" }),
  ];
  const payload = buildPayloadContent([
    {
      eventId: "e1",
      spanId: "s1",
      occurredAt: new Date(T0 + 1),
      latencyMs: 900,
      payload: {
        provider: "openai",
        model: "gpt-5",
        ts: new Date(T0 + 1).toISOString(),
        messages: [
          { role: "user", content: "Where is order 1234?" },
          { role: "assistant", content: "It shipped yesterday." },
        ],
        input_message_count: 1,
      },
    },
  ]);

  const withPayload = buildRunSummary(spans, MAX_SUMMARY_STEPS, payload);
  assert.equal(withPayload.title, "Where is order 1234?");
  assert.equal(withPayload.ask, "Where is order 1234?");
  assert.equal(withPayload.answer, "It shipped yesterday.");
  assert.equal(withPayload.contentCaptured, true);

  const derivedOnly = buildRunSummary(spans, MAX_SUMMARY_STEPS, {
    view: { messages: [], toolCalls: [], contentCaptured: false },
    ask: "Summarize the ticket",
  });
  assert.equal(derivedOnly.ask, "Summarize the ticket");

  const without = buildRunSummary(spans);
  assert.equal(without.ask, null);
  assert.equal(without.contentCaptured, false, "no captured content keeps the callout");
});

test("an invoke_agent root's own ask names the run before its first model call's prompt (RC-740)", () => {
  const ask = JSON.stringify([
    { role: "user", parts: [{ type: "text", content: "label_workflows for project p-1" }] },
  ]);
  const prompt = JSON.stringify([
    { role: "user", parts: [{ type: "text", content: "Name this workflow" }] },
  ]);
  const agentRoot = span({
    spanId: "root",
    parentSpanId: null,
    name: "invoke_agent label_workflows",
    operationName: "invoke_agent",
    attributes: { "gen_ai.operation.name": "invoke_agent", "gen_ai.input.messages": ask },
  });
  const call = span({
    spanId: "m1",
    at: 5,
    spanClass: "llm_call",
    name: "chat",
    attributes: { "gen_ai.input.messages": prompt },
  });
  assert.equal(runAsk([agentRoot, call]), "label_workflows for project p-1");
  assert.equal(buildRunSummary([agentRoot, call]).title, "label_workflows for project p-1");
});

test("any other root's prompt still comes after the first model call's", () => {
  const prompt = JSON.stringify([
    { role: "user", parts: [{ type: "text", content: "Name this workflow" }] },
  ]);
  const plainRoot = span({
    spanId: "root",
    parentSpanId: null,
    name: "agent.run",
    attributes: {
      "gen_ai.input.messages": JSON.stringify([
        { role: "user", parts: [{ type: "text", content: "root text" }] },
      ]),
    },
  });
  const call = span({
    spanId: "m1",
    at: 5,
    spanClass: "llm_call",
    name: "chat",
    attributes: { "gen_ai.input.messages": prompt },
  });
  assert.equal(runAsk([plainRoot, call]), "Name this workflow");
});

test("unifiedRunStatus: the shared rule decides, so a recovered tool failure leaves the run completed", () => {
  const spans = [
    root,
    span({ spanId: "m1", at: 10, spanClass: "llm_call", model: "gpt-5" }),
    span({ spanId: "t1", at: 20, spanClass: "tool", name: "execute_tool lookup", statusCode: 2 }),
    span({ spanId: "m2", at: 30, spanClass: "llm_call", model: "gpt-5" }),
  ];
  assert.equal(buildRunSummary(spans).status, "failed", "off: any failed span fails the run");
  const unified = buildRunSummary(spans, undefined, null, { unifiedRunStatus: true });
  assert.equal(unified.status, "completed");
  assert.equal(unified.totals.failedSpans, 1);
});

test("unifiedRunStatus: a failed last model call, a failed root or a failed reported outcome fail the run", () => {
  const lastCallFailed = [
    root,
    span({ spanId: "m1", at: 10, spanClass: "llm_call" }),
    span({ spanId: "m2", at: 30, spanClass: "llm_call", statusCode: 2 }),
  ];
  const reportedFailed = [
    { ...root, attributes: { "agent.turn.outcome": "errored" } },
    span({ spanId: "m1", at: 10, spanClass: "llm_call" }),
  ];
  const rootError = [{ ...root, statusCode: 2 }];
  for (const spans of [lastCallFailed, reportedFailed, rootError]) {
    assert.equal(
      buildRunSummary(spans, undefined, null, { unifiedRunStatus: true }).status,
      "failed",
    );
  }
});

test("unifiedRunStatus: an earlier failed model call the agent retried does not fail the run", () => {
  const spans = [
    root,
    span({ spanId: "m1", at: 10, spanClass: "llm_call", statusCode: 2 }),
    span({ spanId: "m2", at: 30, spanClass: "llm_call" }),
  ];
  assert.equal(
    buildRunSummary(spans, undefined, null, { unifiedRunStatus: true }).status,
    "completed",
  );
});

/** A run whose first call answered and whose last call was cut off: the history holds a reply. */
function abortedRun(lastFinish: string | null): RunSpan[] {
  const history = JSON.stringify([
    { role: "user", parts: [{ type: "text", content: "Where is order 1234?" }] },
    { role: "assistant", parts: [{ type: "text", content: "Let me look it up." }] },
    { role: "user", parts: [{ type: "text", content: "And order 99?" }] },
  ]);
  return [
    root,
    span({
      spanId: "m1",
      at: 10,
      spanClass: "llm_call",
      outputTokens: 12,
      attributes: {
        "gen_ai.input.messages": history,
        "gen_ai.output.messages": JSON.stringify([
          { role: "assistant", parts: [{ type: "text", content: "Let me look it up." }] },
        ]),
        "gen_ai.response.finish_reasons": ["stop"],
      },
    }),
    span({
      spanId: "m2",
      at: 40,
      spanClass: "llm_call",
      outputTokens: 0,
      attributes: {
        "gen_ai.input.messages": history,
        ...(lastFinish ? { "gen_ai.response.finish_reasons": [lastFinish] } : {}),
      },
    }),
  ];
}

test("an aborted run gives no answer, not an earlier reply from its history", () => {
  const summary = buildRunSummary(abortedRun("abort"));
  assert.equal(summary.answer, null);
  assert.deepEqual(summary.answerMissing, { reason: "aborted" });
});

test("a last call with no finish reason and no output is cut off once the export reports endings", () => {
  const summary = buildRunSummary(abortedRun(null));
  assert.equal(summary.answer, null);
  assert.deepEqual(summary.answerMissing, { reason: "aborted" });
});

test("a run that ended on its answer has no answerMissing", () => {
  const ended = buildRunSummary(abortedRun("stop"));
  assert.equal(ended.answerMissing, undefined);
});
