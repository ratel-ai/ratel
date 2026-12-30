import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationOf } from "./conversation";

type Span = Parameters<typeof conversationOf>[0][number];

const span = (spanId: string, over: Partial<Span>): Span => ({
  spanId,
  name: spanId,
  spanClass: "llm",
  durationMs: 1,
  statusCode: 0,
  attributes: {},
  ...over,
});
const text = (role: string, content: string) => ({ role, parts: [{ type: "text", content }] });
const asks = (id: string, name: string, args: unknown = {}) => ({
  role: "assistant",
  parts: [{ type: "tool_call", id, name, arguments: args }],
});
const answers = (id: string, response: unknown) => ({
  role: "tool",
  parts: [{ type: "tool_call_response", id, response }],
});
const model = (spanId: string, input: unknown[], output: unknown[], statusCode = 0) =>
  span(spanId, {
    statusCode,
    attributes: { "gen_ai.input.messages": input, "gen_ai.output.messages": output },
  });
const tool = (id: string, name: string, over: Partial<Span> = {}, result: unknown = "ok") =>
  span(`span-${id}`, {
    name,
    spanClass: "tool",
    attributes: {
      "gen_ai.tool.call.id": id,
      "gen_ai.tool.name": name,
      "gen_ai.tool.call.arguments": { n: id },
      "gen_ai.tool.call.result": result,
    },
    ...over,
  });

test("each call of the run is there once, with its result, and its own span says that it failed", () => {
  const asked = [text("user", "Refund me")];
  const once = [...asked, asks("a", "find_order", { n: 1 }), answers("a", { id: 7 })];
  const read = conversationOf(
    [
      model("m1", asked, [asks("a", "find_order", { n: 1 })]),
      model("m2", once, [asks("b", "open_ticket", { n: 2 })]),
      tool("b", "open_ticket", { statusCode: 2 }, "timeout"),
      model(
        "m3",
        [...once, asks("b", "open_ticket"), answers("b", "timeout")],
        [text("assistant", "Sorry.")],
      ),
    ],
    null,
  );
  assert.equal(read?.output, "Sorry.");
  assert.deepEqual(read?.toolCalls, [
    { name: "find_order", arguments: { n: 1 }, result: { id: 7 } },
    { name: "open_ticket", arguments: { n: "b" }, error: "timeout" },
  ]);
});

test("a call of an earlier turn, sent again as history, is not a call of this run", () => {
  const history = [text("user", "First"), asks("old", "open_ticket"), answers("old", "T-1")];
  const read = conversationOf(
    [
      model(
        "m1",
        [...history, text("assistant", "Done."), text("user", "And now?")],
        [asks("new", "find_order"), text("assistant", "It is on its way.")],
      ),
    ],
    null,
  );
  assert.deepEqual(
    read?.toolCalls.map(({ name }) => name),
    ["find_order"],
  );
});

test("a failed model call does not make its tool calls failed, and a result that was not kept says so", () => {
  const read = conversationOf(
    [model("m1", [text("user", "Hi")], [asks("a", "find_order")], 2)],
    null,
  );
  assert.deepEqual(read?.toolCalls, [
    { name: "find_order", arguments: {}, result: "(not captured)" },
  ]);
});
