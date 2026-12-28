import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildFeedback,
  type CatalogTool,
  type FeedbackRow,
  feedbackPage,
  withoutContent,
} from "./model";

const T0 = Date.parse("2026-12-20T10:00:00.000Z");
let next = 0;

function row(overrides: Partial<FeedbackRow> = {}): FeedbackRow {
  next += 1;
  return {
    traceId: "t1",
    spanId: `s${next}`,
    parentSpanId: null,
    sessionId: null,
    agent: null,
    mcpServer: null,
    toolName: "give_feedback",
    callId: null,
    args: JSON.stringify({ tool_name: "search_docs", message: "No rows." }),
    failed: false,
    startedAt: new Date(T0),
    durationMs: 100,
    ...overrides,
  };
}

const build = (rows: FeedbackRow[], catalog: CatalogTool[] = []) => buildFeedback(rows, catalog);

test("an item has the feedback's own fields and its links", () => {
  const [item] = build([
    row({
      traceId: "t9",
      spanId: "s9",
      sessionId: "session-1",
      agent: "site-copilot",
      toolName: "mcp__docs__give_feedback",
      mcpServer: "docs",
      failed: true,
    }),
  ]);
  assert.deepEqual(item, {
    traceId: "t9",
    spanId: "s9",
    sessionId: "session-1",
    at: "2026-12-20T10:00:00.000Z",
    agent: "site-copilot",
    server: "docs",
    serverInArguments: false,
    tool: "give_feedback",
    target: { name: "search_docs", toolId: null },
    captured: true,
    message: "No rows.",
    category: null,
    severity: null,
    extra: [],
    failed: true,
  });
});

test("rows that are no feedback call are left out", () => {
  assert.deepEqual(
    build([
      row({ toolName: "submit_feedback" }),
      row({ toolName: "exec", args: JSON.stringify({ command: "search agent-feedback" }) }),
    ]),
    [],
  );
});

test("the spans of one call are one item: the agent's span, with what the others add", () => {
  const items = build([
    row({ spanId: "tool", args: null, sessionId: "session-1", durationMs: 90 }),
    row({ spanId: "client", parentSpanId: "tool", args: null, mcpServer: "docs" }),
    row({ spanId: "server", parentSpanId: "client", mcpServer: "docs-service" }),
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.spanId, "tool");
  assert.equal(items[0]?.message, "No rows.");
  assert.equal(items[0]?.sessionId, "session-1");
  assert.equal(items[0]?.server, "docs");
});

test("one call is also known by its call id, or by a span inside the other with the same words", () => {
  const other = '{"message":"cut"}';
  assert.equal(build([row({ callId: "c1" }), row({ callId: "c1", args: other })]).length, 1);
  const inside = row({ startedAt: new Date(T0 + 10), durationMs: 20, parentSpanId: "http" });
  assert.equal(build([row(), inside]).length, 1);
});

test("two calls stay two items when nothing proves that they are one", () => {
  const later = new Date(T0 + 5_000);
  // The same words again, later in the run.
  assert.equal(build([row(), row({ startedAt: later })]).length, 2);
  // At the same time, about something else.
  assert.equal(build([row(), row({ args: '{"message":"Slow."}' })]).length, 2);
  // No words to compare.
  assert.equal(build([row({ args: null }), row({ args: null })]).length, 2);
  // An SDK that numbers its calls again for each answer.
  assert.equal(
    build([row({ callId: "call_0" }), row({ callId: "call_0", startedAt: later })]).length,
    2,
  );
  // Another trace, also with the same call id.
  assert.equal(build([row({ callId: "c1" }), row({ callId: "c1", traceId: "t2" })]).length, 2);
});

test("the target is matched to one catalog tool, or keeps the name the agent wrote", () => {
  const catalog: CatalogTool[] = [
    { toolId: "docs__search", name: "docs__search" },
    { toolId: "wiki__search", name: "wiki__search" },
    { toolId: "wiki__open", name: "wiki__open" },
    { toolId: "tool-7", name: "refund_order" },
  ];
  const targetOf = (tool_name: string, server: string | null = null) =>
    build([row({ args: JSON.stringify({ tool_name }), mcpServer: server })], catalog)[0]?.target;
  assert.deepEqual(targetOf("docs__search"), { name: "docs__search", toolId: "docs__search" });
  assert.deepEqual(targetOf("refund_order"), { name: "refund_order", toolId: "tool-7" });
  assert.deepEqual(targetOf("search", "wiki"), { name: "wiki__search", toolId: "wiki__search" });
  assert.deepEqual(targetOf("mcp__wiki__search"), { name: "wiki__search", toolId: "wiki__search" });
  assert.deepEqual(targetOf("open"), { name: "wiki__open", toolId: "wiki__open" });
  // Two servers have it, and nothing says which.
  assert.deepEqual(targetOf("search"), { name: "search", toolId: null });
  assert.deepEqual(targetOf("mcp__other__open"), { name: "mcp__other__open", toolId: null });
  assert.equal(build([row({ args: '{"message":"x"}' })], catalog)[0]?.target, null);
});

test("a name that two catalog tools share is matched by its server, or not at all", () => {
  const catalog: CatalogTool[] = [
    { toolId: "docs.search", name: "search" },
    { toolId: "wiki.search", name: "search" },
  ];
  const args = JSON.stringify({ tool_name: "search" });
  const targetOf = (toolName: string) => build([row({ args, toolName })], catalog)[0]?.target;
  assert.deepEqual(targetOf("mcp__docs__give_feedback"), { name: "search", toolId: "docs.search" });
  assert.deepEqual(targetOf("mcp__wiki__give_feedback"), { name: "search", toolId: "wiki.search" });
  assert.deepEqual(targetOf("give_feedback"), { name: "search", toolId: null });
});

test("without content, only what the trace itself names stays", () => {
  const catalog = [{ toolId: "search_docs", name: "search_docs" }];
  const args = JSON.stringify({
    tool_name: "search_docs",
    message: "Secret words",
    category: "Secret words",
    severity: "Secret words",
    note: "Secret words",
  });
  const known = withoutContent(build([row({ args })], catalog));
  assert.deepEqual(known[0]?.target, { name: "search_docs", toolId: "search_docs" });
  const unknown = withoutContent(
    build([row({ args: args.replace("search_docs", "Secret words") })]),
  );
  assert.equal(unknown[0]?.target, null);
  // Through the gateway, the server too is in the arguments.
  const gateway = JSON.stringify({ toolId: "Secret words.give_feedback", args: { message: "m" } });
  const [hidden] = withoutContent(
    build([row({ toolName: "invoke_tool", args: gateway, mcpServer: "gateway" })]),
  );
  assert.equal(hidden?.server, null);
  assert.ok(!JSON.stringify([known, unknown, hidden]).includes("Secret words"));
  const [named] = withoutContent(build([row({ toolName: "mcp__docs__give_feedback" })]));
  assert.equal(named?.server, "docs");
});

test("the page: newest first, counts of the window by target, the filters, the limit", () => {
  const args = (tool_name?: string) => JSON.stringify({ tool_name, message: "m" });
  const at = (minutes: number) => new Date(T0 + minutes * 60_000);
  const items = build([
    row({ traceId: "a", args: args("search"), startedAt: at(1), mcpServer: "docs" }),
    row({ traceId: "b", args: args("search"), startedAt: at(3), mcpServer: "docs" }),
    row({ traceId: "c", args: args("open"), startedAt: at(2), mcpServer: "wiki" }),
    row({ traceId: "d", args: args(), startedAt: at(4), mcpServer: "wiki" }),
  ]);
  const all = feedbackPage(items, { limit: 3 });
  assert.deepEqual(
    all.items.map(({ traceId }) => traceId),
    ["d", "b", "c"],
  );
  assert.equal(all.total, 4);
  assert.deepEqual(all.targets, [
    { target: { name: "search", toolId: null }, count: 2, lastAt: at(3).toISOString() },
    { target: { name: "open", toolId: null }, count: 1, lastAt: at(2).toISOString() },
    { target: null, count: 1, lastAt: at(4).toISOString() },
  ]);
  const search = feedbackPage(items, { limit: 10, target: "search" });
  assert.deepEqual(
    search.items.map(({ traceId }) => traceId),
    ["b", "a"],
  );
  assert.equal(search.total, 2);
  assert.equal(search.targets.length, 3, "the counts stay those of the window");
  assert.equal(feedbackPage(items, { limit: 10, server: "wiki" }).total, 2);
});
