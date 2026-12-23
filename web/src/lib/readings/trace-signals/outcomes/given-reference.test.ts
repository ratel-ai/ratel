import assert from "node:assert/strict";
import { test } from "node:test";
import { turnContentOf } from "@/lib/readings/trace-signals/hallucinations/content-rules";
import { callOfStep } from "@/lib/readings/trace-signals/hallucinations/content-steps";
import { referenceWasGiven } from "@/lib/readings/trace-signals/outcomes/given-reference";
import { fresh, signalTurns } from "@/lib/readings/trace-signals/signals/test-fixtures";

const call = (name: string, args: unknown, result: unknown) => ({
  name,
  args,
  result: result === null ? null : typeof result === "string" ? result : JSON.stringify(result),
});
const missing = (args: unknown) => call("get_ticket", args, null);

test("a record an earlier call returned was given; one the agent made up was not", () => {
  const listed = call("list_tickets", { board: "B-9" }, { tickets: [{ number: "T-104" }] });
  assert.equal(referenceWasGiven(missing({ number: "T-104" }), [listed]), true);
  assert.equal(referenceWasGiven(missing({ board: "B-9", number: "t-104" }), [listed]), true);
  assert.equal(referenceWasGiven(missing({ number: "T-140" }), [listed]), false);
  assert.equal(referenceWasGiven(missing({ number: "T-104" }), []), false);
  // Part of a longer value is not the value.
  const text = call("read_page", {}, { body: "See T-104 for more." });
  assert.equal(referenceWasGiven(missing({ number: "T-104" }), [text]), false);
});

test("a made-up reference beside a given one keeps the blame", () => {
  const listed = call("list_tickets", { board: "B-9" }, { tickets: [{ number: "T-104" }] });
  assert.equal(referenceWasGiven(missing({ board: "B-0", number: "T-104" }), [listed]), false);
});

test("generic values, short ones, states and dates name no record", () => {
  const listed = call("list", {}, { state: "open", all: true, n: 1, since: "2026-05-01" });
  for (const args of [
    { state: "open" },
    { id: "all" },
    { id: 1 },
    { from: "2026-05-01" },
    {},
    null,
  ])
    assert.equal(referenceWasGiven(missing(args), [listed]), false, JSON.stringify(args));
});

test("a call that failed, one with no result, and a search that repeats its query give nothing", () => {
  for (const before of [
    call("get_ticket", {}, { ok: false, error: "not_found", number: "T-104" }),
    call("list_tickets", {}, null),
    call("search", { query: "T-104" }, { query: "T-104", results: [] }),
  ])
    assert.equal(referenceWasGiven(missing({ number: "T-104" }), [before]), false, before.name);
});

test("a result that carries its JSON as text is opened", () => {
  const mcp = call(
    "list_files",
    {},
    { content: [{ type: "text", text: '[{"path":"notes.md"}]' }] },
  );
  assert.equal(referenceWasGiven(call("read_file", { filePath: "notes.md" }, null), [mcp]), true);
});

test("a step is matched to its own call when the conversation carries the calls of earlier turns", () => {
  const [turn] = signalTurns([fresh().invoke("get_ticket").error("get_ticket")]);
  const asked = (id: string, number: string) => ({
    role: "assistant",
    content: [{ type: "tool_call", id, name: "get_ticket", arguments: { number } }],
  });
  const own = turn!.steps.find((step) => step.outcome === "error")!.ordinal;
  const alone = turnContentOf([asked("b", "T-2")], [])!;
  assert.equal(callOfStep(turn!.steps, alone, own), 0);
  const carried = turnContentOf([asked("a", "T-1"), asked("b", "T-2")], [])!;
  assert.equal(callOfStep(turn!.steps, carried, own), 1);
});
