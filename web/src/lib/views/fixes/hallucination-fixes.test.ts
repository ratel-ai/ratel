import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { FixDetail } from "@/components/console/fixes/FixDetail";
import { changeOf } from "@/lib/views/eval-gate/change";
import type { FixPlace, FixRow } from "@/lib/views/health/hallucinations/fixes";
import { render } from "@/lib/views/tasks/test-support";
import { buildFixes } from "./build";
import { possibleEffect, possibleTotal } from "./hallucination-fixes";
import { within } from "./load";
import { isTested, problemFigure } from "./review";
import { shippedFor } from "./shipped";
import { fixesInput, PROJECT_ID } from "./test-fixtures";

/** Hallucinations' fixes on Need you. Every name, id and date here is invented. */

type Over = Partial<FixRow> & { place?: Partial<FixPlace> };
const row = ({ place = {}, ...over }: Over = {}): FixRow => ({
  type: "lookup_first",
  acted: false,
  places: [
    {
      tool: "lookup_order",
      argument: "order_id",
      value: null,
      helper: "find_task",
      currentYear: false,
      missing: false,
      valuesVary: false,
      closest: null,
      occurrences: 12,
      sessions: 11,
      firstAt: "2026-10-01T10:00:00.000Z",
      ...place,
    },
  ],
  kinds: ["unknown_reference"],
  occurrences: 12,
  sessions: 11,
  cases: [
    {
      turnId: "turn-1",
      eventId: "event-1",
      occurredAt: "2026-10-19T10:00:00.000Z",
      kind: "unknown_reference",
      tool: "lookup_order",
      ask: "Where is my <b>order</b>?",
      got: "order_id: A-1",
      want: "order_id: A-7",
    },
  ],
  ...over,
});
const swap = row({
  type: "other_action",
  acted: true,
  place: { tool: "notify", argument: null, value: "read_note", helper: null },
  occurrences: 1,
  sessions: 1,
});
const missing = row({
  type: "missing_tool",
  place: { tool: "export_pdf", argument: null, helper: null },
});
const model = (rows: FixRow[], over: Parameters<typeof fixesInput>[0] = {}) =>
  buildFixes(
    fixesInput({ hallucinations: { rows, found: 48, capped: false, windowDays: 30 }, ...over }),
  );
const ours = (rows: FixRow[], over: Parameters<typeof fixesInput>[0] = {}) =>
  model(rows, over).open.filter((fix) => fix.source === "hallucination");

test("a cause is one fix: verb first, with its kind, count, tools and a prompt to copy", () => {
  const [fix] = ours([row()]);
  assert.equal(fix!.title, "Have the agent look IDs up, never guess them");
  assert.equal(fix!.kind, "prerequisite");
  assert.equal(fix!.id, "hallucination:lookup_first");
  assert.deepEqual(
    fix!.subject.tools.map((tool) => tool.id),
    ["lookup_order"],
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
  assert.equal(fixes[0]!.title, "Return an error for an unknown tool name, never run another tool");
  const absent = fixes.find((fix) => fix.title === "Name only tools that exist in the prompts")!;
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
  assert.match(html, /Get order_id from find_task first/);
  assert.match(html, /Each passes when the first call to the tool works/);
  assert.match(html, /Where is my &lt;b&gt;order&lt;\/b&gt;\?/);
  assert.match(html, /href="[^"]*turn-1[^"]*"/);
});

test("with proven fixes on, it stays, with the instructions for a coding agent", () => {
  const [fix] = ours([row()], { provenOnly: true });
  assert.equal(fix!.actions.copy!.text, ours([row()])[0]!.actions.copy!.text);
  assert.notEqual(fix!.actions.copy!.label, "Copy prompt");
});

test("what a fix could do at most: a share of every hallucination found, said as up to and never as tested", async () => {
  const [fix] = ours([row()]);
  assert.equal(fix!.effect!.value, "Up to 25% fewer hallucinations");
  assert.match(fix!.effect!.detail!, /^12 of the 48 found in the last 30 days, if /);
  // A window with more than was read says which ones the share is of.
  const newest = possibleEffect(12, { found: 500, capped: true, windowDays: 30 });
  assert.match(newest.detail!, /^12 of the newest 500 found in the last 30 days, if /);
  assert.equal(isTested(fix!), false);
  assert.match(possibleEffect(1, { found: 900, capped: false, windowDays: 30 }).value, /1%/);
  for (const proven of [false, true]) {
    const html = await render(
      createElement(FixDetail, { fix: fix!, actions: null, projectId: PROJECT_ID, proven }),
    );
    assert.match(html, /Up to 25% fewer hallucinations/);
    assert.match(html, /12 of the 48 found/);
    assert.doesNotMatch(html, /Not measured/);
  }
});

test("together the fixes add up, and a project without one says nothing", () => {
  const all = model([row(), missing]).open;
  assert.equal(possibleTotal(all)!.figure, "Up to 50%");
  assert.equal(possibleTotal(buildFixes(fixesInput()).open), null);
});

test("a read over its time is told to stop, and one in time is not", async () => {
  let told: AbortSignal | undefined;
  const slow = within(5, (signal) => {
    told = signal;
    return new Promise<never>(() => {});
  });
  await assert.rejects(slow, /took more than 5 ms/);
  assert.equal(told?.aborted, true);
  assert.equal(await within(1_000, async (signal) => signal?.aborted), false);
  assert.equal(await within(null, async (signal) => signal), undefined);
});

test("a shipment covers the tools the cause was on, not one it shows on later", () => {
  const shipped = (at: string) => ({
    "hallucination:lookup_first": { shipmentId: "s-1", version: "v2", shippedAt: at, href: "" },
  });
  const [first] = row().places;
  const later = { ...first!, tool: "cancel_order", firstAt: "2026-10-20T10:00:00.000Z" };
  const [one] = ours([row()]);
  const [two] = ours([row({ places: [first!, later] })]);
  const before = shipped("2026-10-10T10:00:00.000Z");
  assert.equal(shippedFor(before, one!)?.version, "v2");
  assert.equal(shippedFor(before, two!), null);
  assert.equal(shippedFor(shipped("2026-10-21T10:00:00.000Z"), two!)?.version, "v2");
});
