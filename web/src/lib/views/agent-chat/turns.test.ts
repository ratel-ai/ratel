import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessagePart } from "@/lib/agents/threads/types";
import { sendTarget } from "./keys";
import { chatItems, currentApprovals, elapsedLabel, orderThreads } from "./turns";

type Msg = { id: string; author: string; parts: MessagePart[]; createdAt: string };
const at = (second: number) => new Date(Date.UTC(2026, 10, 30, 10, 0, second)).toISOString();
const msg = (id: string, author: string, parts: MessagePart[], second = 0): Msg => ({
  id,
  author,
  parts,
  createdAt: at(second),
});
const text = (value: string): MessagePart => ({ type: "text", text: value });
const tool = (
  name: string,
  status: "ok" | "error" | "refused" = "ok",
  args: Record<string, unknown> = {},
  risk?: "read" | "propose" | "act",
): MessagePart => ({
  type: "tool",
  toolCallId: name,
  name,
  args,
  status,
  ...(risk ? { risk } : {}),
});

test("a turn with no tool is its text alone", () => {
  const items = chatItems([
    msg("h", "human", [text("Hi")]),
    msg("a", "agent", [text("Hello.")], 1),
  ]);
  assert.deepEqual(
    items.map((item) => item.type),
    ["message", "turn"],
  );
  const turn = items[1];
  assert.ok(turn?.type === "turn");
  assert.equal(turn.text, "Hello.");
  assert.equal(turn.tools, null);
});

test("the tools of several agent messages fold into one group with its count, text after", () => {
  const items = chatItems([
    msg("h", "human", [text("Which tools fail?")]),
    msg("a1", "agent", [tool("search_capabilities", "ok", { query: "tool errors" })], 1),
    msg("a2", "agent", [tool("list_span_groups", "ok", { groupBy: "tool", limit: 50 }, "read")], 2),
    msg("a3", "agent", [text("track_material_delivery fails most.")], 3),
  ]);
  assert.equal(items.length, 2);
  const turn = items[1];
  assert.ok(turn?.type === "turn");
  assert.equal(turn.text, "track_material_delivery fails most.");
  assert.equal(turn.tools?.count, 2);
  assert.equal(turn.tools?.errors, 0);
  assert.deepEqual(
    turn.tools?.calls.map(({ id, verb, name, arg, failed }) => ({ id, verb, name, arg, failed })),
    [
      {
        id: "search_capabilities",
        verb: "Searched",
        name: "search_capabilities",
        arg: "tool errors",
        failed: false,
      },
      {
        id: "list_span_groups",
        verb: "Read",
        name: "list_span_groups",
        arg: "tool",
        failed: false,
      },
    ],
  );
});

test("a call keeps its arguments, its outcome and its result line, for its open detail", () => {
  const items = chatItems([
    msg("a1", "agent", [
      {
        type: "tool",
        toolCallId: "c1",
        name: "list_span_groups",
        args: { groupBy: "tool", limit: 50 },
        risk: "read",
        status: "ok",
        summary: "12 groups",
      },
      tool("delete_alert", "refused", {}, "act"),
    ]),
  ]);
  const turn = items[0];
  assert.ok(turn?.type === "turn");
  assert.deepEqual(
    turn.tools?.calls.map(({ args, outcome, summary }) => ({ args, outcome, summary })),
    [
      { args: { groupBy: "tool", limit: 50 }, outcome: "ok", summary: "12 groups" },
      { args: {}, outcome: "refused", summary: null },
    ],
  );
});

test("the text between tool calls is narration and folds with the tools; the answer is what follows the last call", () => {
  const items = chatItems([
    msg("h", "human", [text("Which tools fail most?")]),
    msg("a1", "agent", [text("Let me look at failing traces."), tool("list_span_groups")], 1),
    msg("a2", "agent", [text("Now the error types."), tool("get_trace")], 2),
    msg("a3", "agent", [text("track_material_delivery fails most.")], 3),
  ]);
  const turn = items[1];
  assert.ok(turn?.type === "turn");
  assert.equal(turn.text, "track_material_delivery fails most.");
  assert.deepEqual(turn.notes, ["Let me look at failing traces.", "Now the error types."]);
  assert.equal(turn.tools?.count, 2);
});

test("a turn that ends on a tool call keeps its last words as the answer, not as narration", () => {
  const items = chatItems([
    msg("h", "human", [text("Propose a fix")]),
    msg(
      "a1",
      "agent",
      [text("I made a card for it."), tool("create_card", "ok", {}, "propose")],
      1,
    ),
  ]);
  const turn = items[1];
  assert.ok(turn?.type === "turn");
  assert.equal(turn.text, "I made a card for it.");
  assert.deepEqual(turn.notes, []);
});

test("a failed or refused call is marked, and the group counts it", () => {
  const items = chatItems([
    msg("a1", "agent", [tool("get_trace", "error", { traceId: "abc" }, "read")]),
    msg("a2", "agent", [tool("delete_alert", "refused", {}, "act"), text("I could not.")], 1),
  ]);
  const turn = items[0];
  assert.ok(turn?.type === "turn");
  assert.equal(turn.tools?.count, 2);
  assert.equal(turn.tools?.errors, 2);
  assert.deepEqual(
    turn.tools?.calls.map(({ verb, failed }) => ({ verb, failed })),
    [
      { verb: "Read", failed: true },
      { verb: "Ran", failed: true },
    ],
  );
});

test("an acknowledgement is not shown; a member's message ends the turn", () => {
  const items = chatItems([
    msg("a1", "agent", [tool("list_traces", "ok", {}, "read")]),
    msg("h2", "human", [text("Also costs?")], 1),
    msg("ack", "agent", [{ type: "ack", messageId: "h2", decision: "queue" }, text("Seen.")], 2),
    msg("a2", "agent", [text("Costs are flat.")], 3),
  ]);
  assert.deepEqual(
    items.map((item) => (item.type === "turn" ? `turn:${item.text}` : item.message.id)),
    ["turn:", "h2", "turn:Costs are flat."],
  );
});

test("the thinking row's time", () => {
  assert.equal(elapsedLabel(4_200), "4s");
  assert.equal(elapsedLabel(75_000), "1m 15s");
});

test("threads with a waiting card come first, the rest by last activity", () => {
  const threads = [
    { id: "a", lastMessageAt: at(30), open: false },
    { id: "b", lastMessageAt: at(10), open: false },
    { id: "c", lastMessageAt: at(20), open: true },
  ];
  assert.deepEqual(
    orderThreads(threads, new Set(["b"])).map(({ id }) => id),
    ["b", "c", "a"],
  );
});

test("the approvals in view: those that wait, and those asked since the member's last message", () => {
  const approval = (id: string, status: string, second: number) => ({
    id,
    status,
    createdAt: at(second),
  });
  const shown = currentApprovals(
    [
      approval("old", "approved", 1),
      approval("waits", "pending", 2),
      approval("now", "denied", 6),
      approval("same", "approved", 5),
    ],
    [msg("h1", "human", [], 0), msg("a1", "agent", [], 3), msg("h2", "human", [], 5)],
  );
  assert.deepEqual(
    shown.map(({ id }) => id),
    ["waits", "now", "same"],
  );
  assert.deepEqual(currentApprovals([approval("x", "approved", 1)], []), [
    approval("x", "approved", 1),
  ]);
});

test("with a here action, Enter works with the member and Cmd/Ctrl+Enter asks in the background", () => {
  assert.equal(sendTarget({ modifier: false, hasHere: true }), "here");
  assert.equal(sendTarget({ modifier: true, hasHere: true }), "background");
});

test("without a here action, every send is the one send", () => {
  assert.equal(sendTarget({ modifier: false, hasHere: false }), "background");
  assert.equal(sendTarget({ modifier: true, hasHere: false }), "background");
});
