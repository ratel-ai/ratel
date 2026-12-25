import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FIX_EXAMPLES,
  FIX_MIN_SESSIONS,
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
      repeats: 1,
      worked: false,
      occurredAt: new Date(Date.parse("2026-09-01T10:00:00Z") + n * 60_000),
      ...over,
    };
  });
}

test("a fix needs the same issue on the same tool in enough conversations", () => {
  assert.equal(FIX_MIN_SESSIONS, 3);
  assert.deepEqual(fixRows(findings(2, {})), []);
  // Many times in one conversation is one case.
  assert.deepEqual(fixRows(findings(9, { sessionId: "one" })), []);
  // Two tools with two each are not one tool with four.
  assert.deepEqual(fixRows([...findings(2, { toolId: "a" }), ...findings(2, { toolId: "b" })]), []);
  const [row, ...rest] = fixRows([...findings(3, {}), ...findings(1, { sessionId: "s-x" })]);
  assert.equal(rest.length, 0);
  assert.equal(row!.occurrences, 4);
  assert.equal(row!.sessions, 4);
});

test("only the kinds whose trace names the change get a fix", () => {
  const rows = fixRows(
    [
      "unknown_tool",
      "tool_rerouted",
      "tool_action_changed",
      "unknown_reference",
      "value_not_allowed",
      "wrong_reference",
      "reply_contradicts_result",
      "corrected_by_person",
      "claimed_done_after_failure",
      "done_but_person_says_not",
      "a_later_kind",
    ].flatMap((kind) => findings(3, { kind })),
  );
  assert.deepEqual(rows.map((row) => row.kind).sort(), [
    "tool_action_changed",
    "tool_rerouted",
    "unknown_reference",
    "unknown_tool",
    "value_not_allowed",
  ]);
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
  assert.equal(fixWords(row!, { windowDays: 30, toolContent: true }).note, null);
  const unsure = fixWords(row!, { windowDays: 30, toolContent: false });
  assert.match(unsure.note!, /may have been typed wrong by the person/);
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
  assert.ok(all[1]!.note, "the coverage reaches the words");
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
