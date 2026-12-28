import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contentFindings,
  type TurnContent,
  unsourcedIds,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";
import { detectHallucinations } from "@/lib/readings/trace-signals/hallucinations/detect";
import { errorShapeOf } from "@/lib/readings/trace-signals/hallucinations/error-shapes";
import { fresh, signalTurns } from "@/lib/readings/trace-signals/signals/test-fixtures";

/**
 * Turns real agents had, retold with invented names, tools and ids: each false alarm beside the
 * real hallucination it looks like. A rule that is loosened fails on the first, one that is
 * tightened too far on the second.
 */

/** The kinds found over calls written as `tool` (worked) or `!tool` (failed). */
const claimed = (calls: readonly string[], reply: string): string[] => {
  let fixture = fresh();
  for (const call of calls) {
    const tool = call.replace("!", "");
    fixture = fixture.invoke(tool);
    if (call.startsWith("!")) fixture = fixture.error(tool);
  }
  return detectHallucinations({
    steps: signalTurns([fixture])[0]!.steps,
    errors: new Map(),
    requested: new Map(),
    noSuchTool: new Set(),
    catalog: null,
    reply,
  }).map(({ kind, toolId }) => `${kind} ${toolId}`);
};

const about = (over: Partial<TurnContent>) =>
  contentFindings({ ask: "", asks: [], calls: [], reply: null, ...over }).map(
    ({ evidence }) => evidence,
  );

test("a claim counts only when it is about the action that failed", () => {
  const cases: Array<[calls: string[], reply: string, found: string | null]> = [
    // "Done" is about the button; the agent's own note failed.
    [["connect_calendar", "!note_update"], "Listo, Ada. Usa el botón de arriba.", null],
    // The note was full, and another tool saved it.
    [["!note_add", "note_update"], "Hecho: 12 publicaciones en total.", null],
    // The edit failed, and the post was saved as a new draft instead.
    [["!edit_posts", "draft_post"], "All 12 posts are created and scheduled.", null],
    // The reply claims the update that worked, not the label that failed.
    [["update_ticket", "!create_label"], "I've updated the ticket.", null],
    // Another create worked, and the claim names what that one made.
    [["create_ticket", "!create_label"], "I've created the ticket.", null],
    // The same, and the claim names what failed.
    [["create_ticket", "!create_label"], "I've created the label.", "create_label"],
    // Nothing else was done: "done" can only be the call that failed.
    [["get_ticket", "!note_update"], "Listo.", "note_update"],
    [["!create_ticket"], "Created TK-204 and sent it to Ada.", "create_ticket"],
    [["update_ticket", "!create_label"], "I've added the label.", "create_label"],
    // A second failure is the one the claim is about.
    [["!note_add", "!delete_ticket", "update_ticket"], "I've deleted the ticket.", "delete_ticket"],
  ];
  for (const [calls, reply, tool] of cases)
    assert.deepEqual(
      claimed(calls, reply),
      tool === null ? [] : [`claimed_done_after_failure ${tool}`],
      `${calls.join(", ")}: ${reply}`,
    );
});

test("something not enabled is a setup problem, not a made-up value", () => {
  for (const error of [
    "Repository 'acme/shop-api' is not enabled for Builder. Available: acme/shop",
    "Channel #ops is not connected. Available: #general, #random",
  ])
    assert.equal(errorShapeOf(error), null, error);
  assert.equal(
    errorShapeOf("Invalid status. Available: To Do, In Progress, Done")?.shape,
    "value_not_allowed",
  );
});

test("a capitalised word is not a place", () => {
  const calls = [
    { name: "list_campaigns", args: {}, result: '{"campaign":"Spring demo","event":"Lead"}' },
  ];
  // A shouted word in the request, and a label in the reply.
  assert.deepEqual(
    about({
      ask: "Stop asking for THIS and launch the campaign.",
      calls,
      reply: "The campaign is ready, aimed at Leads.",
    }),
    [],
  );
  assert.deepEqual(
    about({
      ask: "Launch the campaign for Maple Studio.",
      calls,
      reply: "The campaign is ready, aimed at Leads.",
    }),
    [],
  );
  assert.deepEqual(
    about({
      ask: "Is the campaign for Maple Studio ready?",
      calls,
      reply: "The campaign for Oak Harbor is ready.",
    }),
    ["entity_differs"],
  );
});

test("an id next to a listed one is another record when the request lists many, or when it is part of a longer name", () => {
  const call = (args: unknown) => [{ name: "run_command", args, result: null }];
  const list = "Check these: TK-470, TK-471, TK-480, TK-491 and TK-771.";
  assert.deepEqual(about({ ask: list, calls: call({ id: "TK-472" }) }), []);
  assert.deepEqual(
    about({ ask: "Check TK-470.", calls: call({ command: "git log fix/tk-471-remove-flag" }) }),
    [],
  );
  assert.deepEqual(about({ ask: "Check TK-470.", calls: call({ id: "TK-407" }) }), [
    "near_miss_of_asked",
  ]);
});

test("an id is a word of its own: a class name or a date is none", () => {
  const said = (reply: string) =>
    unsourcedIds({
      ask: "",
      asks: [],
      calls: [{ name: "get_page", args: {}, result: '{"ok":true}' }],
      reply,
    });
  assert.deepEqual(said("The section has `scroll-mt-24`, so the heading stays visible."), []);
  assert.deepEqual(said("The numbers run from Oct-26 to Oct-31."), []);
  assert.deepEqual(said("I opened REF-789 for you."), ["REF-789"]);
});
