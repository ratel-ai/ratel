import assert from "node:assert/strict";
import { test } from "node:test";
import { HALLUCINATION_KINDS } from "@/lib/readings/trace-signals/hallucinations/kinds";
import {
  FIX_EXAMPLES,
  FIX_SURE_SESSIONS,
  fixRows,
  fixWords,
} from "@/lib/views/health/hallucinations/fixes";
import { hallucinationsLinks } from "@/lib/views/health/hallucinations/page-links";
import {
  buildHallucinationsPage,
  type PageCoverage,
  type PageFinding,
} from "@/lib/views/health/hallucinations/page-model";
import { parseHallucinationsQuery } from "@/lib/views/health/hallucinations/paths";

let n = 0;
/** `count` findings of one shape, each in a conversation of its own unless `over` says which. */
function findings(count: number, over: Partial<PageFinding>): PageFinding[] {
  return Array.from({ length: count }, () => {
    n += 1;
    return {
      id: `f-${String(n).padStart(4, "0")}`,
      turnId: `turn-${n}`,
      sessionId: `s-${n}`,
      stepOrdinal: 1,
      eventId: `event-${n}`,
      kind: "value_not_allowed",
      toolId: "set_ticket_status",
      requestedToolId: null,
      evidence: "lists_allowed_values",
      repeats: 1,
      worked: false,
      occurredAt: new Date(Date.parse("2026-09-01T10:00:00Z") + n * 60_000),
      ...over,
    };
  });
}

test("every kind has a fix of its own, from its first finding", () => {
  const rows = fixRows(HALLUCINATION_KINDS.flatMap((kind) => findings(1, { kind })));
  assert.deepEqual(rows.map((row) => row.kind).sort(), [...HALLUCINATION_KINDS].sort());
  const words = rows.map((row) => fixWords(row, { windowDays: 30, toolContent: true }));
  assert.equal(new Set(words.map((fix) => fix.title)).size, HALLUCINATION_KINDS.length);
  assert.equal(new Set(words.map((fix) => fix.fix)).size, HALLUCINATION_KINDS.length);
  // A kind a later version writes and this page does not know has none.
  assert.deepEqual(fixRows(findings(3, { kind: "a_later_kind" })), []);
});

test("each tool has its own fix, and every finding is in exactly one", () => {
  const list = [
    ...findings(2, { toolId: "a" }),
    ...findings(3, { toolId: "b" }),
    ...findings(1, { toolId: "b", kind: "unknown_reference" }),
  ];
  const rows = fixRows(list);
  assert.equal(rows.length, 3);
  assert.equal(
    rows.reduce((sum, row) => sum + row.occurrences, 0),
    list.length,
  );
});

test("a wrong record or answer is split by what was wrong; other kinds are not split by evidence", () => {
  const titles = (kind: string, evidence: string[]) =>
    fixRows(evidence.flatMap((one) => findings(1, { kind, evidence: one }))).map(
      (row) => fixWords(row, { windowDays: 30, toolContent: true }).title,
    );
  const records = titles("wrong_reference", [
    "near_miss_of_asked",
    "asked_other_id",
    "named_other_entity",
  ]);
  assert.equal(new Set(records).size, 3);
  assert.equal(
    new Set(titles("reply_contradicts_result", ["date_differs", "entity_differs"])).size,
    2,
  );
  assert.equal(titles("unknown_reference", ["entity_not_found", "no_entity_matched"]).length, 1);
});

test("a fix the trace does not prove says it is worth testing; one seen rarely says it may be chance", () => {
  const words = (count: number, over: Partial<PageFinding>) =>
    fixWords(fixRows(findings(count, over))[0]!, { windowDays: 30, toolContent: true });
  assert.equal(FIX_SURE_SESSIONS, 3);
  assert.equal(words(3, {}).toTest, false);
  assert.deepEqual(words(3, {}).notes, []);
  const answer = words(3, { kind: "corrected_by_person" });
  assert.equal(answer.toTest, true);
  assert.match(answer.prompt, /test the change/);
  assert.deepEqual(words(1, {}).notes, ["Seen in only 1 conversation, so it may be chance."]);
  // Many times in one conversation is still one conversation.
  assert.match(words(9, { sessionId: "one" }).notes[0]!, /only 1 conversation,/);
});

test("the most frequent comes first, and the examples are its newest, in different conversations", () => {
  const rows = fixRows([
    ...findings(3, { toolId: "a" }),
    ...findings(5, { toolId: "b" }),
    ...findings(4, { toolId: "b", sessionId: "again" }),
  ]);
  assert.deepEqual(
    rows.map((row) => [row.toolId, row.occurrences, row.sessions]),
    [
      ["b", 9, 6],
      ["a", 3, 3],
    ],
  );
  const { examples } = rows[0]!;
  assert.equal(examples.length, FIX_EXAMPLES);
  assert.equal(new Set(examples.map((example) => example.turnId)).size, FIX_EXAMPLES);
  // "again" holds the four newest, and gives one.
  assert.equal(examples[0]!.turnId, `turn-${n}`);
  assert.equal(examples[1]!.turnId, `turn-${n - 4}`);
});

test("a rerouted name is one fix per pair of names", () => {
  const over = { kind: "tool_rerouted", toolId: "entity_lookup", worked: true };
  const rows = fixRows([
    ...findings(3, { ...over, requestedToolId: "get_task" }),
    ...findings(3, { ...over, requestedToolId: "find_task" }),
  ]);
  assert.deepEqual(rows.map((row) => row.requestedToolId).sort(), ["find_task", "get_task"]);
});

test("each kind's words name its tools and its own change", () => {
  const words = (over: Partial<PageFinding>) =>
    fixWords(fixRows(findings(3, over))[0]!, { windowDays: 30, toolContent: true });

  const value = words({});
  assert.equal(value.title, "set_ticket_status gets values it doesn't accept");
  assert.match(value.fix, /List the allowed values in the input schema of set_ticket_status/);

  const alias = words({
    kind: "tool_rerouted",
    toolId: "entity_lookup",
    requestedToolId: "get_task",
  });
  assert.equal(alias.title, "Agents call get_task, but the tool is named entity_lookup");
  assert.match(alias.fix, /Add get_task as an alias of entity_lookup/);

  // A reroute that changes what is done must never be made permanent by an alias.
  const block = words({
    kind: "tool_action_changed",
    toolId: "create_task",
    requestedToolId: "update_task",
  });
  assert.match(block.fix, /Stop running create_task when the agent asks for update_task/);
  assert.doesNotMatch(block.fix, /alias/);
  assert.match(block.prompt, /Do not add update_task as an alias/);

  const missing = words({ kind: "unknown_tool", toolId: "export_pdf" });
  assert.equal(missing.title, "Agents call export_pdf, which doesn't exist");
  assert.match(missing.fix, /Remove export_pdf from the prompt/);

  const record = words({ kind: "unknown_reference", toolId: "get_order" });
  assert.equal(record.title, "get_order is asked for records that don't exist");
  assert.match(record.fix, /where its IDs come from/);
});

test("without the conversation, a record that doesn't exist may be the person's typo, and the fix says so", () => {
  const [row] = fixRows(findings(3, { kind: "unknown_reference", toolId: "get_order" }));
  assert.deepEqual(fixWords(row!, { windowDays: 30, toolContent: true }).notes, []);
  const unsure = fixWords(row!, { windowDays: 30, toolContent: false });
  assert.match(unsure.notes[0]!, /may have been typed wrong by the person/);
  assert.match(unsure.prompt, /may have been typed wrong by the person/);
});

test("the prompt carries the problem, the change, how to check it and how to undo it", () => {
  const [row] = fixRows([...findings(3, {}), ...findings(1, { sessionId: "s-y" })]);
  const { prompt } = fixWords(row!, { windowDays: 7, toolContent: true });
  for (const part of ["## Problem", "## Change", "## Why", "## To undo", "## How to check"])
    assert.ok(prompt.includes(part), part);
  assert.match(prompt, /4 times in 4 conversations over the last 7 days/);
  assert.match(prompt, /set_ticket_status/);
});

const coverage: PageCoverage = {
  requestedToolIds: true,
  errorText: true,
  replies: true,
  modelReads: true,
  toolContent: false,
};
const linksOf = (list: PageFinding[], search: Record<string, string> = {}) =>
  hallucinationsLinks(
    buildHallucinationsPage(
      {
        projectId: "p1",
        windowDays: 30,
        findings: list,
        turns: 100,
        lastReadAt: new Date("2026-09-02T00:00:00Z"),
        capped: false,
        coverage,
      },
      parseHallucinationsQuery(search),
    ),
  );

test("the page's fixes follow the picked group and kind, and open each example on its call", () => {
  const list = [
    ...findings(3, {}),
    ...findings(4, { kind: "unknown_tool", toolId: "export_pdf" }),
    ...findings(3, { kind: "unknown_reference", toolId: "get_order" }),
  ];
  const all = linksOf(list).fixes;
  assert.deepEqual(
    all.map((fix) => fix.kind),
    ["unknown_tool", "unknown_reference", "value_not_allowed"],
  );
  assert.ok(all[1]!.notes.length > 0, "the coverage reaches the words");
  assert.match(
    all[0]!.examples[0]!.panelHref,
    /\/project\/p1\/health\/hallucinations\?open=unknown_tool&turn=turn-\d+&call=event-\d+$/,
  );
  assert.deepEqual(
    linksOf(list, { group: "tool" }).fixes.map((fix) => fix.kind),
    ["unknown_tool"],
  );
  assert.deepEqual(
    linksOf(list, { kind: "value_not_allowed" }).fixes.map((fix) => fix.kind),
    ["value_not_allowed"],
  );
  assert.deepEqual(linksOf(list, { group: "answer" }).fixes, []);
});
