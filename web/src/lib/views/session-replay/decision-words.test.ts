import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecisionTiming } from "@/lib/ingest/decisions/decision";
import { decisionWhen } from "./decision-words";

const START = new Date("2026-12-01T10:00:00Z");
const none: DecisionTiming = {
  reported: false,
  durationMs: 700,
  carrier: "run",
  carrierStartedAt: START,
  afterTool: null,
};

test("a decision with its own time needs no words, unless it ran inside a tool call", () => {
  const own = { reported: true, startedAt: START, durationMs: 700 } as const;
  assert.equal(decisionWhen({ ...own, insideTool: null }, { by: "time" }), null);
  assert.equal(
    decisionWhen({ ...own, insideTool: "search_books" }, { by: "time" }),
    "It ran inside the call to search_books, so that call's time includes it.",
  );
});

test("a position that the trace does not give is said to be chosen, with its reason", () => {
  const missing = "The trace does not say when it ran. ";
  assert.equal(
    decisionWhen(none, { by: "tool", tool: "search_books", calls: 1 }),
    `${missing}It is after the call to search_books because the project's mapping says so.`,
  );
  assert.equal(
    decisionWhen(none, { by: "tool", tool: "search_books", calls: 3 }),
    `${missing}The mapping puts it after search_books, which this turn called 3 times. It is after the last call.`,
  );
  assert.equal(
    decisionWhen(none, { by: "turn_end", tool: "search_books" }),
    `${missing}The mapping puts it after search_books, which this turn did not call. It is at the end of the turn.`,
  );
  assert.equal(
    decisionWhen(none, { by: "turn_end", tool: null }),
    `${missing}It is at the end of the turn because nothing gives its position.`,
  );
  assert.equal(
    decisionWhen({ ...none, carrier: "step" }, { by: "step" }),
    `${missing}It is after the step that reported it.`,
  );
});
