import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { FixDetail } from "@/components/console/fixes/FixDetail";
import { changeOf } from "@/lib/views/eval-gate/change";
import type { FixRow } from "@/lib/views/health/hallucinations/fixes";
import { render } from "@/lib/views/tasks/test-support";
import { buildFixes } from "./build";
import { problemFigure } from "./review";
import { fixesInput, PROJECT_ID } from "./test-fixtures";

/** Hallucinations' fixes on Need you. Every name, id and date here is invented. */

const row = (over: Partial<FixRow> = {}): FixRow => ({
  key: '["lookup_first","lookup_order","order_id",null]',
  type: "lookup_first",
  tool: "lookup_order",
  argument: "order_id",
  value: null,
  helper: "find_task",
  acted: false,
  currentYear: false,
  valuesVary: false,
  swaps: [],
  kinds: ["unknown_reference"],
  occurrences: 12,
  sessions: 11,
  cases: [
    {
      turnId: "turn-1",
      eventId: "event-1",
      occurredAt: "2026-10-19T10:00:00.000Z",
      kind: "unknown_reference",
      ask: "Where is my <b>order</b>?",
      got: "order_id: A-1",
      want: "order_id: A-7",
    },
  ],
  ...over,
});
const swap = row({
  key: "other_action",
  type: "other_action",
  tool: "notify",
  argument: null,
  helper: null,
  acted: true,
  swaps: [{ asked: "read_note", ran: "notify", closest: "lookup_order" }],
  occurrences: 1,
  sessions: 1,
});
const missing = row({
  key: "missing",
  type: "missing_tool",
  tool: "export_pdf",
  argument: null,
  helper: null,
});
const model = (rows: FixRow[], over: Parameters<typeof fixesInput>[0] = {}) =>
  buildFixes(fixesInput({ hallucinations: { rows, windowDays: 30 }, ...over }));
const ours = (rows: FixRow[], over: Parameters<typeof fixesInput>[0] = {}) =>
  model(rows, over).open.filter((fix) => fix.source === "hallucination");

test("a cause is one fix: verb first, with its kind, count, tools and a prompt to copy", () => {
  const [fix] = ours([row()]);
  assert.equal(fix!.title, "Call find_task before lookup_order");
  assert.equal(fix!.kind, "prerequisite");
  assert.match(fix!.id, /^hallucination:[0-9a-f]{16}$/);
  assert.deepEqual(
    fix!.subject.tools.map((tool) => tool.id),
    ["find_task", "lookup_order"],
  );
  assert.deepEqual(problemFigure(fix!), { display: "12", caption: "Hallucinations" });
  assert.equal(fix!.evidence!.strength, "solid");
  assert.equal(fix!.evidence!.detail, "Seen 12 times in 11 conversations");
  assert.match(fix!.actions.copy!.text, /## Test/);
  assert.deepEqual([fix!.actions.apply, fix!.actions.dismiss], [false, false]);
});

test("the id is the cause's: more conversations keep it, another cause has another", () => {
  const id = (one: FixRow) => ours([one])[0]!.id;
  assert.equal(id(row()), id(row({ occurrences: 40, sessions: 31 })));
  assert.notEqual(id(row()), id(missing));
});

test("every other fix stays, in its own order", () => {
  const before = buildFixes(fixesInput()).open.map((fix) => fix.id);
  const after = model([row(), swap, missing]).open;
  assert.deepEqual(
    after.filter((fix) => fix.source !== "hallucination").map((fix) => fix.id),
    before,
  );
  assert.equal(after.length, before.length + 3);
});

test("a tool that changed data for another action is listed first, and a tool that doesn't exist is no pin", () => {
  const fixes = ours([row(), missing, swap]);
  assert.equal(fixes[0]!.title, "Stop running notify when the agent asks for read_note");
  const absent = fixes.find((fix) => fix.title === "Remove export_pdf from the prompts")!;
  assert.deepEqual(absent.subject.tools, []);
});

test("a stored run is never replayed for it: its kind alone would simulate another change", () => {
  for (const fix of ours([row(), swap])) {
    const change = changeOf(fix);
    assert.match(change.unsupportedReason!, /Send the requests in its test again/);
    assert.equal(change.replay, undefined);
  }
});

test("the Panel has the change, its steps, and each conversation as text with its trace", async () => {
  const [fix] = ours([row()]);
  const html = await render(
    createElement(FixDetail, { fix: fix!, actions: null, projectId: PROJECT_ID }),
  );
  assert.match(html, /Have the agent get order_id from find_task/);
  assert.match(html, /Each passes when the first call to lookup_order works/);
  assert.match(html, /Where is my &lt;b&gt;order&lt;\/b&gt;\?/);
  assert.match(html, /href="[^"]*turn-1[^"]*"/);
});

test("with proven fixes on, it stays, with the instructions for a coding agent", () => {
  const [fix] = ours([row()], { provenOnly: true });
  assert.equal(fix!.actions.copy!.text, ours([row()])[0]!.actions.copy!.text);
  assert.notEqual(fix!.actions.copy!.label, "Copy prompt");
});
