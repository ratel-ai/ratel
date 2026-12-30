import assert from "node:assert/strict";
import { test } from "node:test";
import { indexSpans } from "./attr-resolve";
import {
  deriveToolInvocations,
  isEmptyResult,
  resultErrorOf,
  resultFailureOf,
  toolErrorType,
} from "./derive-tools";
import { deriveSpanDimensions } from "./dimensions";
import type { AttrMap, DecodedSpan } from "./types";

/** The tool rows as ingest builds them: with the export's span dimensions. */
function withDimensions(spans: DecodedSpan[]) {
  return deriveToolInvocations(spans, deriveSpanDimensions(spans, indexSpans(spans)));
}

const T0 = Date.UTC(2026, 8, 30, 12, 0, 0);
const TRACE = "a".repeat(32);

function span(over: Partial<DecodedSpan> & { attributes?: AttrMap }): DecodedSpan {
  return {
    traceId: TRACE,
    spanId: "1".repeat(16),
    parentSpanId: null,
    name: "execute_tool find_task",
    kind: 1,
    startUnixMs: T0,
    endUnixMs: T0 + 250,
    attributes: {},
    events: [],
    statusCode: 0,
    resourceAttributes: { "service.name": "pm-agent" },
    scopeName: null,
    ...over,
  };
}

test("a gen_ai execute_tool span becomes one invoke_end on the otlp lane", () => {
  const [row] = deriveToolInvocations([
    span({
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": "find_task",
        "gen_ai.tool.call.id": "call_1",
        "gen_ai.conversation.id": "conv-9",
        "user.id": "u-ada",
      },
    }),
  ]);
  assert.equal(row.type, "invoke_end");
  assert.equal(row.ingestSource, "otlp");
  assert.equal(row.toolId, "find_task");
  assert.equal(row.invocationId, "call_1");
  assert.equal(row.sessionId, "conv-9");
  assert.equal(row.endUserId, "u-ada");
  assert.equal(row.tookMs, 250);
  assert.equal(row.traceId, TRACE);
  assert.equal(row.sourceId, "pm-agent");
  assert.equal(row.clientEventId, `otlp:tool:${TRACE}:${"1".repeat(16)}`);
  assert.equal(row.payload.dialect, "genai");
  assert.equal(row.payload.has_session, true);
});

test("each dialect's tool span is recognised and named", () => {
  const cases: Array<[string, Partial<DecodedSpan>]> = [
    [
      "openinference",
      {
        name: "find_task",
        attributes: { "openinference.span.kind": "TOOL", "tool.name": "find_task" },
      },
    ],
    [
      "traceloop",
      {
        name: "find_task.tool",
        attributes: { "traceloop.span.kind": "tool", "traceloop.entity.name": "find_task" },
      },
    ],
    [
      "langsmith",
      {
        name: "find_task",
        attributes: { "langsmith.span.kind": "tool", "gen_ai.tool.name": "find_task" },
      },
    ],
    [
      "vercel",
      {
        name: "ai.toolCall",
        attributes: { "ai.toolCall.name": "find_task", "ai.toolCall.id": "c1" },
      },
    ],
    [
      "mcp",
      { name: "tools/call find_task", kind: 3, attributes: { "mcp.method.name": "tools/call" } },
    ],
    ["genai", { name: "execute_tool find_task", attributes: {} }],
  ];
  for (const [dialect, over] of cases) {
    const rows = deriveToolInvocations([span(over)]);
    assert.equal(rows.length, 1, dialect);
    assert.equal(rows[0].toolId, "find_task", dialect);
    assert.equal(rows[0].payload.dialect, dialect, dialect);
  }
});

test("spans that are not tool calls derive nothing", () => {
  const rows = deriveToolInvocations([
    span({
      name: "chat claude",
      attributes: { "gen_ai.operation.name": "chat", "gen_ai.request.model": "m" },
    }),
    span({ name: "invoke_agent pm", attributes: { "gen_ai.operation.name": "invoke_agent" } }),
    span({ name: "HTTP GET", attributes: {} }),
  ]);
  assert.equal(rows.length, 0);
});

test("session and user resolve from an ancestor, then the resource, then fall back to the trace", () => {
  const root = span({
    spanId: "2".repeat(16),
    name: "invoke_agent pm",
    attributes: {
      "gen_ai.operation.name": "invoke_agent",
      "session.id": "s-root",
      "gen_ai.agent.name": "pm-agent",
    },
  });
  const tool = span({
    parentSpanId: root.spanId,
    attributes: { "gen_ai.tool.name": "find_task", "gen_ai.operation.name": "execute_tool" },
  });
  const [fromAncestor] = deriveToolInvocations([tool, root]);
  assert.equal(fromAncestor.sessionId, "s-root");
  assert.equal(fromAncestor.payload.agent, "pm-agent");

  const [fromResource] = deriveToolInvocations([
    span({
      attributes: { "gen_ai.operation.name": "execute_tool" },
      resourceAttributes: { "session.id": "s-res" },
    }),
  ]);
  assert.equal(fromResource.sessionId, "s-res");

  const [fallback] = deriveToolInvocations([
    span({ attributes: { "gen_ai.operation.name": "execute_tool" } }),
  ]);
  assert.equal(fallback.sessionId, TRACE);
  assert.equal(fallback.payload.has_session, false);
  assert.equal(
    fallback.invocationId,
    "1".repeat(16),
    "the span id stands in for a missing call id",
  );
});

test("conversation id wins over session.id", () => {
  const [row] = deriveToolInvocations([
    span({
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "session.id": "s",
        "gen_ai.conversation.id": "c",
      },
    }),
  ]);
  assert.equal(row.sessionId, "c");
});

test("errors: status, error.type, MCP tool_error, tool status and exceptions", () => {
  assert.equal(toolErrorType(span({ statusCode: 2 })), "error");
  assert.equal(
    toolErrorType(span({ attributes: { "error.type": "tool_not_found" } })),
    "tool_not_found",
  );
  assert.equal(toolErrorType(span({ attributes: { "gen_ai.tool.status": "error" } })), "error");
  assert.equal(
    toolErrorType(span({ attributes: { success: false, error_type: "timeout" } })),
    "timeout",
  );
  assert.equal(
    toolErrorType(
      span({
        events: [
          { name: "exception", timeUnixMs: T0, attributes: { "exception.type": "ValueError" } },
        ],
      }),
    ),
    "ValueError",
  );
  assert.equal(toolErrorType(span({ attributes: { "gen_ai.tool.status": "success" } })), null);

  const [row] = deriveToolInvocations([
    span({
      name: "tools/call update_status",
      attributes: { "mcp.method.name": "tools/call", "error.type": "tool_error" },
    }),
  ]);
  assert.equal(row.type, "invoke_error");
  assert.equal(row.errorMessage, "tool_error");
  assert.equal(row.payload.error_type, "tool_error");
});

test("a failed call keeps its error's words: the span's status message, else the exception's message, cut short", () => {
  const [byStatus] = deriveToolInvocations([
    span({
      statusCode: 2,
      statusMessage: "404 Not Found: no RFI-047 on PRJ-2041",
      attributes: { "gen_ai.operation.name": "execute_tool", "error.type": "404" },
    }),
  ]);
  assert.equal(byStatus.errorMessage, "404", "the error's type stays the type");
  assert.equal(byStatus.payload.error_text, "404 Not Found: no RFI-047 on PRJ-2041");

  const [byException] = deriveToolInvocations([
    span({
      attributes: { "gen_ai.operation.name": "execute_tool" },
      events: [
        {
          name: "exception",
          timeUnixMs: T0,
          attributes: {
            "exception.type": "KeyError",
            "exception.message": "Order ORD-1 not found",
          },
        },
      ],
    }),
  ]);
  assert.equal(byException.payload.error_text, "Order ORD-1 not found");

  const [long] = deriveToolInvocations([
    span({
      statusCode: 2,
      statusMessage: "x".repeat(2_000),
      attributes: { "gen_ai.operation.name": "execute_tool" },
    }),
  ]);
  assert.equal(String(long.payload.error_text).length, 500);

  // A call that worked, or failed with no words, keeps none.
  const [ok] = deriveToolInvocations([
    span({ statusMessage: "fine", attributes: { "gen_ai.operation.name": "execute_tool" } }),
  ]);
  assert.equal("error_text" in ok.payload, false);
  const [bare] = deriveToolInvocations([
    span({ statusCode: 2, attributes: { "gen_ai.operation.name": "execute_tool" } }),
  ]);
  assert.equal("error_text" in bare.payload, false);
});

test("a tool span nested in another tool span counts once", () => {
  const outer = span({
    spanId: "3".repeat(16),
    attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "find_task" },
  });
  const inner = span({
    spanId: "4".repeat(16),
    parentSpanId: outer.spanId,
    name: "tools/call find_task",
    attributes: { "mcp.method.name": "tools/call" },
  });
  const rows = deriveToolInvocations([inner, outer]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].spanId, outer.spanId);
});

test("content becomes an argument hash and an empty-result bit, never text", () => {
  const [row] = deriveToolInvocations([
    span({
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.call.arguments": '{"q":"secret"}',
        "gen_ai.tool.call.result": "[]",
      },
    }),
  ]);
  assert.equal(row.payload.result_empty, true);
  assert.match(String(row.payload.arg_hash), /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(row).includes("secret"));

  const [noContent] = deriveToolInvocations([
    span({ attributes: { "gen_ai.operation.name": "execute_tool" } }),
  ]);
  assert.equal("result_empty" in noContent.payload, false);
  assert.equal("arg_hash" in noContent.payload, false);
});

test("an emitter's own argument hash is kept apart from the hash of the sent arguments", () => {
  const [sentOnly] = deriveToolInvocations([
    span({
      attributes: { "gen_ai.operation.name": "execute_tool", "ratel.tool.arg_hash": "h-1" },
    }),
  ]);
  assert.equal(sentOnly.payload.sent_arg_hash, "h-1");
  assert.equal("arg_hash" in sentOnly.payload, false, "arg_hash stays what it was before RTL-410");
});

test("isEmptyResult", () => {
  for (const empty of [
    "[]",
    "{}",
    "null",
    "",
    "No results found.",
    '{"results":[]}',
    '{"content":[{"type":"text","text":""}]}',
  ]) {
    assert.equal(isEmptyResult(empty), true, empty);
  }
  for (const full of [
    '[{"id":1}]',
    '{"id":1}',
    "Task T-12 assigned",
    '{"results":[{"id":1}]}',
    "0",
  ]) {
    assert.equal(isEmptyResult(full), false, full);
  }
});

test("a call whose result reports a failure is an error, typed by its HTTP status and error code", () => {
  const result = JSON.stringify({
    ok: false,
    error: '/api/ads/budget failed (HTTP 403): {"ok":false,"error":"tool_not_declared"}',
  });
  const [row] = deriveToolInvocations([
    span({
      attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.call.result": result },
    }),
  ]);
  assert.equal(row.type, "invoke_error");
  assert.equal(row.payload.error_type, "result:http_403:tool_not_declared");
  assert.equal("result_empty" in row.payload, false, "an error is never also an empty result");
  assert.ok(!JSON.stringify(row).includes("/api/ads"), "the text itself is not stored");
});

test("resultFailureOf reads the failure shapes tools return, and nothing else", () => {
  const failed: [unknown, string][] = [
    ['{"ok":false,"error":"insufficient_credits"}', "result:insufficient_credits"],
    ['{"success":false,"statusCode":429}', "result:http_429"],
    ['{"isError":true,"content":[{"type":"text","text":"boom"}]}', "result"],
    ['{"status":"failed"}', "result"],
    ['{"error":{"code":"rate_limited","message":"slow down"}}', "result:rate_limited"],
    // Cut short by an import's trim: still opens as a failure.
    [
      '{"ok":false,"error":"/x failed (HTTP 500): {\\"ok\\":false,\\"error\\":\\"missing_provenance\\"',
      "result:http_500:missing_provenance",
    ],
    [{ ok: false }, "result"],
  ];
  for (const [value, type] of failed) assert.equal(resultFailureOf(value), type, String(value));
  for (const fine of [
    '{"ok":true,"verdict":"fail","score":0}',
    '{"results":[],"error":null}',
    '{"ok":true,"error":"ignored"}',
    "The deploy failed with an error",
    "[]",
    null,
  ]) {
    assert.equal(resultFailureOf(fine), null, String(fine));
  }
});

test("spans without ids or a name are skipped", () => {
  assert.equal(
    deriveToolInvocations([
      span({ spanId: "", attributes: { "gen_ai.operation.name": "execute_tool" } }),
    ]).length,
    0,
  );
  assert.equal(
    deriveToolInvocations([
      span({ name: "tool", attributes: { "openinference.span.kind": "TOOL" } }),
    ]).length,
    0,
  );
});

test("an MCP call seen by client and server keys on the client's sending span on both sides", () => {
  const outer = span({
    spanId: "a".repeat(16),
    name: "tools/call find_task",
    kind: 3,
    attributes: {
      "mcp.method.name": "tools/call",
      "gen_ai.tool.name": "find_task",
      "gen_ai.conversation.id": "conv-1",
    },
  });
  const send = span({
    spanId: "b".repeat(16),
    parentSpanId: "a".repeat(16),
    name: "MCP send tools/call find_task",
    kind: 3,
    attributes: { "mcp.method.name": "tools/call" },
  });
  const server = span({
    spanId: "c".repeat(16),
    parentSpanId: "b".repeat(16),
    name: "tools/call find_task",
    kind: 2,
    attributes: {
      "mcp.method.name": "tools/call",
      "gen_ai.tool.name": "find_task",
      "mcp.session.id": "mcp-1",
    },
  });
  const [client] = deriveToolInvocations([outer, send]);
  const [serverRow] = deriveToolInvocations([server]);
  assert.equal(client.clientEventId, `otlp:tool:${TRACE}:${"b".repeat(16)}`);
  assert.equal(serverRow.clientEventId, client.clientEventId, "the store keeps one of the two");
  assert.equal(client.sessionId, "conv-1", "a conversation id wins over the MCP session");
  assert.equal(serverRow.sessionId, "mcp-1", "the MCP session when nothing else is there");
});

test("the official MCP SDK's client span names the tool only in its span name", () => {
  const [row] = deriveToolInvocations([
    span({
      name: "MCP send tools/call get_task",
      kind: 3,
      parentSpanId: "f".repeat(16),
      attributes: { "mcp.method.name": "tools/call" },
    }),
  ]);
  assert.equal(row.toolId, "get_task");
});

test("a tool call that is its trace's root span is marked root_tool", () => {
  const [root] = deriveToolInvocations([
    span({
      name: "tools/call find_task",
      kind: 2,
      attributes: { "mcp.method.name": "tools/call", "mcp.session.id": "mcp-1" },
    }),
  ]);
  const [child] = deriveToolInvocations([
    span({
      parentSpanId: "f".repeat(16),
      attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "find_task" },
    }),
  ]);
  assert.equal(root.payload.root_tool, true);
  assert.equal(root.sessionId, "mcp-1");
  assert.equal(root.payload.has_session, true);
  assert.equal("root_tool" in child.payload, false);
});

test("session and user from the AI SDK 7 runtime context and OpenLLMetry association properties", () => {
  const parent = span({
    spanId: "a".repeat(16),
    name: "invoke_agent pm-agent",
    attributes: {
      "ai.settings.context.sessionId": "sess-ai",
      "ai.settings.context.userId": "user-ai",
    },
  });
  const tool = span({
    parentSpanId: "a".repeat(16),
    attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "find_task" },
  });
  const [aiSdk] = deriveToolInvocations([parent, tool]);
  assert.deepEqual([aiSdk.sessionId, aiSdk.endUserId], ["sess-ai", "user-ai"]);
  const [traceloop] = deriveToolInvocations([
    span({
      name: "find_task.tool",
      attributes: {
        "traceloop.span.kind": "tool",
        "traceloop.entity.name": "find_task",
        "traceloop.association.properties.session_id": "sess-tl",
        "traceloop.association.properties.user_id": "user-tl",
      },
    }),
  ]);
  assert.deepEqual([traceloop.sessionId, traceloop.endUserId], ["sess-tl", "user-tl"]);
});

test("a plain-text result that says the tool does not exist is recorded beside the ok outcome", () => {
  const rowFor = (result: string) =>
    deriveToolInvocations([
      span({
        attributes: {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": "search_v2",
          "gen_ai.tool.call.result": result,
        },
      }),
    ])[0]!;
  for (const said of [
    "Tool search_v2 not found",
    "Error: search_v2 is not a valid tool, try one of [search].",
    "Unknown tool: search_v2",
    "no such tool",
    "Error: function 'search_v2' does not exist",
  ]) {
    const row = rowFor(said);
    assert.equal(row.type, "invoke_end", said);
    assert.equal(row.payload.result_no_such_tool, true, said);
  }
  for (const fine of [
    "User not found",
    "No results",
    "Tool hammer is in stock",
    "The order was found",
    '{"tool":"search_v2 not found"}',
  ]) {
    assert.equal(rowFor(fine).payload.result_no_such_tool, undefined, fine);
  }
});

test("a result whose text opens with a failure is recorded by its class beside the ok outcome, without its text", () => {
  const rowFor = (result: string) =>
    deriveToolInvocations([
      span({
        attributes: {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": "run_query",
          "gen_ai.tool.call.result": result,
        },
      }),
    ])[0]!;
  const hidden: [string, string][] = [
    ["Error: column 'amount' does not exist", "error"],
    ["[ERROR] upstream refused the request", "error"],
    ["fatal: not a git repository", "error"],
    ["Traceback (most recent call last):\n  File x", "exception"],
    ["ValueError: invalid literal for int()", "exception"],
    ["Permission denied (publickey)", "denied"],
    ["403 Forbidden", "http"],
    ["HTTP/1.1 503 Service Unavailable", "http"],
    ["Request timed out after 30s", "timeout"],
    ["Failed to open the file", "failed"],
    ["Unable to connect to the database", "failed"],
    ['"Error: rate limit"', "error"],
    ["error 500 from upstream", "error"],
    ["Forbidden", "denied"],
    ["Forbidden: you cannot read this board", "denied"],
    ["Unauthorized - token expired", "denied"],
    ["Not authorized (missing scope)", "denied"],
    ["Timeout", "timeout"],
    ["Timeout: the upstream did not answer", "timeout"],
    ["timed out", "timeout"],
    ["Failed", "failed"],
    ["Failed: could not reach the host", "failed"],
    ["failed to parse the response", "failed"],
    [
      '{"content":[{"type":"text","text":"Error: no access to this board"}],"isError":false}',
      "error",
    ],
  ];
  for (const [said, kind] of hidden) {
    assert.equal(resultErrorOf(said), kind, said);
    const row = rowFor(said);
    assert.equal(row.type, "invoke_end", said);
    assert.equal(row.payload.result_error, kind, said);
    // A slice long enough to be the text's own (a short one is in any payload).
    if (said.length >= 20) {
      assert.ok(!JSON.stringify(row.payload).includes(said.slice(7, 20)), "the text is not kept");
    }
  }
  for (const fine of [
    "0 errors found",
    "No results",
    "Could not find a matching customer",
    "The error rate fell to 2%",
    "Tool search_v2 not found",
    "Errors: none",
    '{"rows":[{"error_count":0}]}',
    "Done.",
    "",
    // A tool's own answer that opens with an error word, but is not an error.
    "timeout: 30s",
    "Timeout = 45 seconds",
    "Failed: 0, passed: 12",
    "failed 0 of 12 tests",
    "Failed checks: 0",
    "Error-free: 12 checks passed",
    "Error rate: 0.2%",
    "Errors: 0",
    "Forbidden City is in Beijing",
    "Forbidden words list updated",
    "Unauthorized access attempts: 0",
    "Cannot be empty? no, value ok",
    "Failed: 0.0, passed: 4",
  ]) {
    assert.equal(resultErrorOf(fine), null, fine);
    assert.equal(rowFor(fine).payload.result_error, undefined, fine);
  }
  // An error word before a status code or a failure count, and an error with a path, a query
  // string or a question in it, stay errors: the answers above never hide them.
  for (const [said, kind] of [
    ["Error: 500", "error"],
    ["error: 404", "error"],
    ["fatal: 1", "error"],
    ["failed: 3", "failed"],
    ["Error: request to /api/items?id=3 failed", "error"],
    ["Failed to fetch /v1/search?q=abc", "failed"],
    ["Error: is the token valid?", "error"],
    ["Forbidden: who are you?", "denied"],
  ] as const) {
    assert.equal(resultErrorOf(said), kind, said);
  }
  // A result whose structure says it failed is a failed call already.
  const failed = rowFor('{"ok":false,"error":"boom"}');
  assert.equal(failed.type, "invoke_error");
  assert.equal(failed.payload.result_error, undefined);
});

test("an MCP tool row names its server in `server`; a tool row with no MCP server keeps it null (RC-808)", () => {
  const root = span({
    spanId: "9".repeat(16),
    name: "invoke_agent pm",
    attributes: { "gen_ai.operation.name": "invoke_agent" },
  });
  const [prefixed] = withDimensions([
    root,
    span({
      parentSpanId: "9".repeat(16),
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": "github__create_issue",
      },
    }),
  ]);
  assert.equal(prefixed.server, "github");
  assert.equal(
    prefixed.payload.agent,
    "invoke_agent pm",
    "the payload agent keeps its old rule: the span name",
  );

  const [plain] = withDimensions([
    span({
      attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "find_task" },
    }),
  ]);
  assert.equal(plain.server, null);
  assert.equal(
    "agent" in plain.payload,
    false,
    "no agent attribute: the payload names none, as before",
  );

  const [provided] = withDimensions([
    span({
      kind: 2,
      name: "tools/call find_task",
      attributes: { "mcp.method.name": "tools/call", "gen_ai.tool.name": "find_task" },
      resourceAttributes: { "service.name": "tasks-mcp" },
    }),
  ]);
  assert.equal(provided.server, "tasks-mcp", "the server's own span: its service");

  for (const row of [prefixed, plain, provided]) {
    for (const key of ["agentKey", "agentSource", "mcpServer", "mcpServerSource", "mcpRole"]) {
      assert.equal(key in row, false, `a row has no ${key} field: trace_events has no such column`);
    }
  }
});

test("a framework tool span takes the MCP server of the MCP client span under it (RC-808)", () => {
  const [row] = withDimensions([
    span({
      attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "find_task" },
    }),
    span({
      spanId: "2".repeat(16),
      parentSpanId: "1".repeat(16),
      kind: 3,
      name: "tools/call find_task",
      attributes: {
        "mcp.method.name": "tools/call",
        "gen_ai.tool.name": "find_task",
        "ratel.upstream.server": "tasks",
      },
    }),
  ]);
  assert.equal(row.spanId, "1".repeat(16));
  assert.equal(row.server, "tasks");
});

test("without the export's dimensions a tool row is the row of main: no server, the same payload agent (RC-811)", () => {
  const spans = [
    span({
      spanId: "9".repeat(16),
      name: "invoke_agent pm",
      attributes: { "gen_ai.operation.name": "invoke_agent" },
    }),
    span({
      parentSpanId: "9".repeat(16),
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": "github__create_issue",
      },
    }),
  ];
  const [bare] = deriveToolInvocations(spans);
  const [full] = withDimensions(spans);
  assert.equal(bare.server, null, "the dimensions are never derived inside the builder");
  assert.equal(bare.payload.agent, "invoke_agent pm");
  assert.deepEqual({ ...full, server: null }, bare, "only `server` comes from the dimensions");
});

// AOBS-5: the MCP server and the skill of a tool call.
test("an MCP tool row carries its server from mcp.server.name", () => {
  const [row] = deriveToolInvocations([
    span({
      name: "execute_tool mcp__beluga_board__task_update",
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": "mcp__beluga_board__task_update",
        "gen_ai.tool.type": "extension",
        "mcp.server.name": "beluga_board",
        "ratel.tool.base_name": "task_update",
      },
    }),
  ]);
  assert.equal(row.server, "beluga_board");
  assert.equal(row.skillId, null);
  assert.equal(row.toolId, "mcp__beluga_board__task_update");
});

test("the server falls back to the mcp__server__tool name", () => {
  const [row] = deriveToolInvocations([
    span({
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": "mcp__claude_ai_Slack__slack_read_channel",
      },
    }),
  ]);
  assert.equal(row.server, "claude_ai_Slack");
});

test("a Skill tool row carries the skill's name", () => {
  const [row] = deriveToolInvocations([
    span({
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": "Skill",
        "ratel.skill.name": "pr-review",
        "ratel.skill.source": "userSettings",
        "ratel.skill.trigger": "model",
      },
    }),
  ]);
  assert.equal(row.skillId, "pr-review");
  assert.equal(row.server, null);
});

/** A Claude Code tool call: the tool span always ends UNSET, its execution child says how it went. */
function claudeToolCall(
  execution: Partial<DecodedSpan>,
  tool: Partial<DecodedSpan> = {},
): DecodedSpan[] {
  const parent = span({
    name: "claude_code.tool",
    attributes: {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "Bash",
      "gen_ai.tool.call.id": "toolu_1",
    },
    ...tool,
  });
  const child = span({
    spanId: "2".repeat(16),
    parentSpanId: parent.spanId,
    name: "claude_code.tool.execution",
    ...execution,
  });
  // A child ends first, so it is exported first.
  return [child, parent];
}

const SHELL_ERROR: Partial<DecodedSpan> = {
  statusCode: 2,
  statusMessage: "exit code 1",
  attributes: { success: false, error_class: "ShellError" },
};

test("a Claude Code tool call whose execution span failed is one invoke_error with its class", () => {
  const rows = deriveToolInvocations(claudeToolCall(SHELL_ERROR));
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.type, "invoke_error");
  assert.equal(row.toolId, "Bash");
  assert.equal(row.spanId, "1".repeat(16), "the row stays the tool span's");
  assert.equal(row.errorMessage, "ShellError");
  assert.equal(row.payload.error_type, "ShellError");
  assert.equal(row.payload.error_text, "exit code 1");
});

test("a failed Claude Code execution without error_class (before 2.1.268) is still an error", () => {
  // `error` can hold the whole message, which is content: it is never read as the type.
  const [row] = deriveToolInvocations(
    claudeToolCall({ statusCode: 2, attributes: { success: false, error: "cat: /etc/x: denied" } }),
  );
  assert.equal(row.type, "invoke_error");
  assert.equal(row.errorMessage, "error");
  assert.equal(JSON.stringify(row).includes("/etc/x"), false);
});

test("a Claude Code tool call whose execution span worked stays an invoke_end", () => {
  const [row] = deriveToolInvocations(claudeToolCall({ attributes: { success: true } }));
  assert.equal(row.type, "invoke_end");
  assert.equal(row.errorMessage, null);
});

test("an error the Claude Code tool span names itself wins over its execution span's", () => {
  const [row] = deriveToolInvocations(
    claudeToolCall(SHELL_ERROR, {
      statusMessage: "too slow",
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": "Bash",
        "error.type": "timeout",
      },
    }),
  );
  assert.equal(row.errorMessage, "timeout");
  assert.equal(row.payload.error_text, "too slow");
});

test("only a direct execution child of a claude_code.tool span fails the call", () => {
  const otherParent = deriveToolInvocations(
    claudeToolCall(SHELL_ERROR, { name: "execute_tool Bash" }),
  );
  assert.equal(otherParent[0].type, "invoke_end");

  const otherChild = deriveToolInvocations(claudeToolCall({ ...SHELL_ERROR, name: "retry" }));
  assert.equal(otherChild[0].type, "invoke_end");

  // An Agent call holds its sub-agent's spans: a failure deeper inside is not the Agent call's.
  const nested = deriveToolInvocations([
    ...claudeToolCall({ attributes: { success: true } }),
    span({
      ...SHELL_ERROR,
      spanId: "3".repeat(16),
      parentSpanId: "2".repeat(16),
      name: "claude_code.tool.execution",
    }),
  ]);
  assert.equal(nested.length, 1);
  assert.equal(nested[0].type, "invoke_end");
});
