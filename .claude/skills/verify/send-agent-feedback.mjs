/**
 * Sends the traces of an agent that reports problems with its own tools, for the flow of
 * `verify.sh --agent-feedback`: one call in each form that Ratel reads, and three calls that are no
 * agent feedback. It posts to the traces route of the running app, as an exporter does. All of it is
 * invented. Prints the trace id of the newest report.
 *
 *   node send-agent-feedback.mjs <app-url> <api-key>
 */
import { randomBytes } from "node:crypto";

const [, , url, key] = process.argv;
const HOUR = 3_600_000;
const hex = (bytes) => randomBytes(bytes).toString("hex");
const attributes = (values) =>
  Object.entries(values).map(([name, value]) => ({ key: name, value: { stringValue: value } }));

const REPORTS = [
  {
    ask: "Which subcontractors have an expired insurance certificate?",
    tool: "mcp__sitedocs__give_feedback",
    args: {
      tool_name: "get_subcontractor_compliance",
      message:
        "Expected: the expiry date of each certificate. Actual: the status only, with no date. Workaround: I read each certificate one at a time.",
      category: "missing_capability",
      severity: "medium",
    },
  },
  {
    ask: "Find the concrete strength in the spec book.",
    tool: "mcp__sitedocs__give_feedback",
    args: {
      tool_name: "search_spec_book",
      message:
        "Expected: the section on concrete. Actual: an empty list with no error for a query with a slash. Workaround: I searched again without the slash.",
      category: "tool_error",
      severity: "high",
      query_shape: "two words with a slash",
    },
  },
  {
    ask: "What does the spec say about rebar cover?",
    tool: "give_feedback",
    args: {
      tool_name: "search_spec_book",
      message: "The result has page numbers of the old edition.",
      category: "confusing_output",
      severity: "low",
    },
  },
  {
    // Through the Ratel gateway.
    ask: "Move the steel delivery to Friday.",
    tool: "invoke_tool",
    args: {
      toolId: "sitedocs__give_feedback",
      args: { message: "No tool can move a delivery to another day.", category: "missing_capability" },
    },
  },
  {
    // A server with one tool that takes commands.
    ask: "How many people opened the daily log this week?",
    tool: "mcp__analytics__exec",
    args: {
      command:
        'call agent-feedback {"feedback_type":"mcp","summary":"The schema of the query tool is too long to read in one call.","sentiment":"negative","suggested_improvement":"Give a short form first."}',
    },
  },
  {
    // A tracer that writes the arguments under its own keys.
    ask: "Is the supplier page online?",
    tool: "agentweb_feedback",
    tracer: "openinference",
    args: { message: "The page reader stopped after the first screen.", rating: "2" },
  },
  // No agent feedback: a product tool for end users, a lookup, and a search for the word.
  { ask: "Tell the office I like the app.", tool: "submit_feedback", args: { message: "I like the app" } },
  { ask: "Which tools are there?", tool: "mcp__analytics__exec", args: { command: "info agent-feedback" } },
  { ask: "What is give_feedback?", tool: "search_spec_book", args: { query: "give_feedback" } },
];

const now = Date.now();
const traces = REPORTS.map((report, i) => {
  const traceId = hex(16);
  const root = hex(8);
  const start = now - (REPORTS.length - i) * 5 * HOUR;
  const span = (spanId, parentSpanId, name, from, to, values) => ({
    traceId,
    spanId,
    ...(parentSpanId ? { parentSpanId } : {}),
    name,
    kind: 1,
    startTimeUnixNano: `${start + from}000000`,
    endTimeUnixNano: `${start + to}000000`,
    attributes: attributes({ "gen_ai.conversation.id": `field-chat-${i + 1}`, ...values }),
  });
  const args = JSON.stringify(report.args);
  const call =
    report.tracer === "openinference"
      ? { "openinference.span.kind": "TOOL", "tool.name": report.tool, "input.value": args }
      : {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": report.tool,
          "gen_ai.tool.call.arguments": args,
        };
  return [
    span(root, null, "invoke_agent site-copilot", 0, 4_000, {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "site-copilot",
      "gen_ai.input.messages": JSON.stringify([
        { role: "user", parts: [{ type: "text", content: report.ask }] },
      ]),
    }),
    span(hex(8), root, `execute_tool ${report.tool}`, 1_000, 1_400, call),
  ];
});

const response = await fetch(`${url}/api/v1/traces`, {
  method: "POST",
  headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
  body: JSON.stringify({
    resourceSpans: [
      {
        resource: { attributes: attributes({ "service.name": "site-copilot" }) },
        scopeSpans: [{ scope: { name: "verify" }, spans: traces.flat() }],
      },
    ],
  }),
});
if (!response.ok) throw new Error(`the traces route answered ${response.status}`);
console.log(traces[5][0].traceId);
