import assert from "node:assert/strict";
import { test } from "node:test";
import { feedbackCallOf, parseFeedback, splitToolName } from "./calls";

const ARGS = { tool_name: "search_meetings", message: "Expected 3 results, got none." };

test("a built-in feedback tool counts under its own name and under a server's prefix", () => {
  const names = [
    "give_feedback",
    "mcp__granola__give_feedback",
    "mcp__plugin_notes__granola__give_feedback",
    "granola__give_feedback",
    "granola.give_feedback",
    "granola/give_feedback",
    "granola:give_feedback",
    "agentweb_feedback",
    "mcp__agentweb__agentweb_feedback",
    "agent-feedback",
    "mcp__analytics__agent-feedback",
  ];
  for (const name of names)
    assert.deepEqual(feedbackCallOf(name, JSON.stringify(ARGS))?.args, ARGS, name);
  assert.equal(feedbackCallOf("mcp__granola__give_feedback", ARGS)?.tool, "give_feedback");
});

test("a product tool that collects feedback from end users does not count", () => {
  const names = [
    "feedback",
    "submit_feedback",
    "collect_feedback",
    "user_feedback",
    "customer-feedback",
    "send_customer_feedback",
    "mcp__shop__submit_feedback",
    "get_feedback",
    "list_agent_feedback",
    "give_feedback_form",
    "customer_give_feedback",
    "not-agent-feedback",
    "support_agent-feedback",
    "my_agentweb_feedback",
    "give_feedback__list",
  ];
  for (const name of names) assert.equal(feedbackCallOf(name, ARGS), null, name);
});

test("a call through the Ratel gateway counts by its inner tool", () => {
  const call = feedbackCallOf("invoke_tool", {
    toolId: "granola__give_feedback",
    args: ARGS,
  });
  assert.deepEqual(call, {
    tool: "give_feedback",
    args: ARGS,
    server: "granola",
    serverInArguments: true,
  });
  assert.equal(
    feedbackCallOf("invoke_tool", { toolId: "shop__submit_feedback", args: ARGS }),
    null,
  );
  assert.equal(
    feedbackCallOf("invoke_tool", { toolId: "search", args: { q: "give_feedback" } }),
    null,
  );
});

test("an exec tool counts only for a command that calls agent-feedback", () => {
  const input = { feedback_type: "mcp", summary: "The schema was too long." };
  const json = JSON.stringify(input);
  for (const command of [
    `call agent-feedback ${json}`,
    `  call --json agent-feedback ${json}\n`,
    `call --json --confirm analytics:agent-feedback ${json}`,
  ])
    assert.deepEqual(
      feedbackCallOf("mcp__analytics__exec", { command, context: "x" }),
      {
        tool: "agent-feedback",
        args: input,
        server: "analytics",
        serverInArguments: false,
      },
      command,
    );
  const gateway = { toolId: "analytics__exec", args: { command: `call agent-feedback ${json}` } };
  assert.deepEqual(feedbackCallOf("invoke_tool", gateway)?.args, input);
  for (const command of [
    "info agent-feedback",
    "search agent-feedback",
    "schema agent-feedback details",
    "call agent-feedback",
    `call agent-feedback-list ${json}`,
    'call docs-search {"query":"call agent-feedback {}"}',
    `echo 'call agent-feedback ${json}'`,
    `ls; call agent-feedback ${json}`,
  ])
    assert.equal(feedbackCallOf("mcp__analytics__exec", { command }), null, command);
  assert.equal(feedbackCallOf("exec", { command: ["call agent-feedback {}"] }), null);
  assert.equal(feedbackCallOf("execute", { command: `call agent-feedback ${json}` }), null);
});

test("arguments that cannot be read still give a call, with no details", () => {
  for (const args of [undefined, null, "", "{ cut off", "[1]", 7, "null"])
    assert.deepEqual(feedbackCallOf("give_feedback", args)?.args, null, String(args));
  assert.equal(
    feedbackCallOf("mcp__analytics__exec", { command: 'call agent-feedback {"summary":' })?.args,
    null,
  );
  assert.equal(parseFeedback(null).captured, false);
});

test("the fields of each tool's own schema", () => {
  assert.deepEqual(
    parseFeedback({ ...ARGS, category: "tool_error", severity: "high", meeting_id: "m-1" }),
    {
      captured: true,
      target: "search_meetings",
      message: ARGS.message,
      category: "tool_error",
      severity: "high",
      extra: [{ name: "meeting_id", value: "m-1" }],
    },
  );
  assert.deepEqual(parseFeedback({ message: "Slow.", rating: 2 }), {
    captured: true,
    target: null,
    message: "Slow.",
    category: null,
    severity: null,
    extra: [{ name: "rating", value: "2" }],
  });
  const report = parseFeedback({
    summary: "Too long.",
    feedback_type: "mcp",
    category: "tool_input_schema",
    friction_points: ["a", "b"],
  });
  assert.equal(report.message, "Too long.");
  assert.equal(report.category, "tool_input_schema");
  assert.deepEqual(report.extra, [
    { name: "feedback_type", value: "mcp" },
    { name: "friction_points", value: '["a","b"]' },
  ]);
  assert.equal(parseFeedback({ toolName: "a", feedback: "b" }).target, "a");
  assert.equal(parseFeedback({ tool: "a", text: "b" }).message, "b");
});

test("a field of another type or a very long one never breaks the item", () => {
  const long = "x".repeat(20_000);
  const parsed = parseFeedback({
    tool_name: { id: 1 },
    message: long,
    note: long,
    empty: "  ",
    nothing: null,
    ...Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i])),
  });
  assert.equal(parsed.target, null);
  assert.equal(parsed.message?.length, 4_000);
  assert.equal(parsed.extra.length, 12);
  assert.ok(parsed.extra.every(({ value }) => value.length <= 500));
  assert.ok(!parsed.extra.some(({ name }) => name === "empty" || name === "nothing"));
});

test("a very long tool name is refused at once: an exporter controls it", () => {
  const long = `${"__".repeat(200_000)}give_feedback.`;
  const started = performance.now();
  assert.equal(feedbackCallOf(long, ARGS), null);
  assert.equal(feedbackCallOf("invoke_tool", { toolId: long, args: ARGS }), null);
  assert.equal(feedbackCallOf(`${"a__".repeat(200)}give_feedback`, ARGS), null);
  assert.ok(performance.now() - started < 200);
});

test("the server is what stands before the last separator", () => {
  assert.deepEqual(splitToolName("mcp__docs__search"), { server: "docs", name: "search" });
  assert.deepEqual(splitToolName("docs.v2/search"), { server: "docs.v2", name: "search" });
  assert.deepEqual(splitToolName("mcp__search"), { server: null, name: "search" });
  assert.deepEqual(splitToolName("search"), { server: null, name: "search" });
  assert.deepEqual(splitToolName("docs__"), { server: null, name: "docs__" });
});
