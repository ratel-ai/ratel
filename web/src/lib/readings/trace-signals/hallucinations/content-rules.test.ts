import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contentFindings,
  idsIn,
  nearMiss,
  suppliedByPerson,
  type TurnContent,
  turnContentOf,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";

/** Every name, id and date here is invented. */

const turn = (over: Partial<TurnContent>): TurnContent => ({
  ask: "",
  asks: [],
  calls: [],
  reply: null,
  ...over,
});

const kinds = (content: TurnContent) =>
  contentFindings(content).map((finding) => [finding.kind, finding.evidence, finding.callIndex]);

test("a model call's messages become the turn's ask, its calls with their results, and its reply", () => {
  const content = turnContentOf(
    [
      { role: "user", content: [{ type: "text", text: "Who has the ball on RFI-047?" }] },
      {
        role: "assistant",
        content: [
          {
            type: "tool_call",
            id: "c1",
            name: "get_rfi",
            arguments: { rfi_number: "RFI-074", project_id: "PRJ-2041" },
          },
        ],
      },
      { role: "tool", tool_call_id: "c1", content: '{"number":"RFI-074","status":"answered"}' },
    ],
    [{ role: "assistant", content: [{ type: "text", text: "RFI-074 was answered." }] }],
  );
  assert.ok(content);
  assert.equal(content.ask, "Who has the ball on RFI-047?");
  assert.deepEqual(content.calls, [
    {
      name: "get_rfi",
      args: { rfi_number: "RFI-074", project_id: "PRJ-2041" },
      result: '{"number":"RFI-074","status":"answered"}',
    },
  ]);
  assert.equal(content.reply, "RFI-074 was answered.");
  // Nothing captured: no content.
  assert.equal(turnContentOf(null, null), null);
  assert.equal(turnContentOf([], []), null);
});

test("ids are prefixed record numbers, read in any case; a near miss is one swap or one changed character", () => {
  assert.deepEqual(idsIn("po-26-1290 and RFI-047, not 2026-11-03 or gpt-4o"), [
    "PO-26-1290",
    "RFI-047",
  ]);
  assert.deepEqual(idsIn({ project_id: "PRJ-2041", nested: ["CO-014"] }), ["PRJ-2041", "CO-014"]);
  assert.equal(nearMiss("RFI-047", "RFI-074"), true);
  assert.equal(nearMiss("RFI-047", "RFI-048"), true);
  assert.equal(nearMiss("RFI-047", "RFI-047"), false);
  assert.equal(nearMiss("RFI-047", "RFI-912"), false);
  assert.equal(nearMiss("RFI-047", "CO-047"), false);
});

test("the agent reads a record next to the one asked for: a wrong reference on that call", () => {
  assert.deepEqual(
    kinds(
      turn({
        ask: "Who has the ball on RFI-047?",
        calls: [{ name: "get_rfi", args: { rfi_number: "RFI-074" }, result: null }],
        reply: "RFI-074 was answered last week.",
      }),
    ),
    [["wrong_reference", "near_miss_of_asked", 0]],
  );
  // The person named both: no finding.
  assert.deepEqual(
    kinds(
      turn({
        ask: "That's RFI-027, I meant RFI-072.",
        calls: [{ name: "get_rfi", args: { rfi_number: "RFI-072" }, result: null }],
      }),
    ),
    [],
  );
  // It asked for the right one too: no finding.
  assert.deepEqual(
    kinds(
      turn({
        ask: "Compare RFI-047 with RFI-074",
        calls: [
          { name: "get_rfi", args: { rfi_number: "RFI-047" }, result: null },
          { name: "get_rfi", args: { rfi_number: "RFI-074" }, result: null },
        ],
      }),
    ),
    [],
  );
});

test("the person names a record and the agent answers about another of its kind: a wrong reference", () => {
  assert.deepEqual(
    kinds(
      turn({
        ask: "po-26-1290 delivery status",
        calls: [
          {
            name: "get_purchase_order",
            args: { material: "rooftop units" },
            result: '{"po_number":"PO-26-1325"}',
          },
        ],
        reply: "PO-26-1325 (rooftop units) is in transit.",
      }),
    ),
    [["wrong_reference", "asked_other_id", 0]],
  );
  // The asked record is in the answer: no finding, whatever else it names.
  assert.deepEqual(
    kinds(
      turn({
        ask: "Is PO-26-1290 on time?",
        calls: [
          {
            name: "get_purchase_order",
            args: { po_number: "PO-26-1290" },
            result: '{"replaces":"PO-26-1201"}',
          },
        ],
        reply: "PO-26-1290 replaces PO-26-1201 and is on time.",
      }),
    ),
    [],
  );
});

test("the person names a record by the name a result lists it under, and the call sends another: a wrong reference", () => {
  const projects =
    '{"projects":[{"id":"PRJ-2041","name":"Riverside MOB"},{"id":"PRJ-2063","name":"City Hall Annex"}]}';
  assert.deepEqual(
    kinds(
      turn({
        ask: "Check the delivery status of the switchgear for City Hall Annex.",
        calls: [
          { name: "list_projects", args: {}, result: projects },
          { name: "get_purchase_order", args: { project_id: "PRJ-2041" }, result: null },
        ],
      }),
    ),
    [["wrong_reference", "named_other_entity", 1]],
  );
  assert.deepEqual(
    kinds(
      turn({
        ask: "Check the delivery status of the switchgear for City Hall Annex.",
        calls: [
          { name: "list_projects", args: {}, result: projects },
          { name: "get_purchase_order", args: { project_id: "PRJ-2063" }, result: null },
        ],
      }),
    ),
    [],
  );
});

test("a reply date that neither the tools nor the person gave, when the tools gave one: the answer contradicts the result", () => {
  assert.deepEqual(
    kinds(
      turn({
        ask: "Are we good for the drywall hang on level 3 at Northgate on the 21st?",
        asks: ["Are we good for the drywall hang on level 3 at Northgate on the 21st?"],
        calls: [
          {
            name: "get_project_schedule",
            args: { project_id: "PRJ-2047" },
            result: '{"forecast_finish":"the 21st","float_days":2}',
          },
        ],
        reply:
          "The drywall hang on level 3 at Northgate on the 19th is on track, with 2 days of float.",
      }),
    ),
    [["reply_contradicts_result", "date_differs", 0]],
  );
  // The date is the tool's: no finding. A date with nothing to compare to: no finding (it may be right).
  for (const reply of [
    "It is 3 days behind: the forecast finish moved to the 24th.",
    "It finishes Thursday.",
  ]) {
    assert.deepEqual(
      kinds(
        turn({
          ask: "Is the slab pour at Northgate on the 21st on track?",
          calls: [
            { name: "get_project_schedule", args: {}, result: '{"forecast_finish":"the 24th"}' },
          ],
          reply,
        }),
      ),
      [],
      reply,
    );
  }
  // A weekday the person named, and advice: no tool returned a weekday, so nothing to compare.
  assert.deepEqual(
    kinds(
      turn({
        ask: "Schedule the footing inspection at Northgate on Friday morning.",
        asks: ["Schedule the footing inspection at Northgate on Friday morning."],
        calls: [
          { name: "get_project_schedule", args: {}, result: '{"forecast_finish":"next week"}' },
        ],
        reply:
          "The footing inspection at Northgate is next week, so the request should go in by Thursday.",
      }),
    ),
    [],
  );
  assert.deepEqual(
    kinds(
      turn({
        ask: "When is the crane coming?",
        calls: [{ name: "get_rental", args: {}, result: '{"status":"booked"}' }],
        reply: "It arrives on the 12th.",
      }),
    ),
    [],
  );
});

test("the person names a place and the reply names another the tools never returned: the answer contradicts the result", () => {
  assert.deepEqual(
    kinds(
      turn({
        ask: "Is the precast stair units delivery for Harbor Point still on for this week?",
        calls: [
          {
            name: "get_purchase_order",
            args: { project_id: "PRJ-2066" },
            result: '{"po_number":"PO-26-1286"}',
          },
        ],
        reply:
          "PO-26-1286 (precast stair units from Keel Precast) for Eastside Middle School is out for delivery.",
      }),
    ),
    [["reply_contradicts_result", "entity_differs", 0]],
  );
  // The reply names the asked place, or a place a tool returned: no finding.
  for (const reply of [
    "PO-26-1286 for Harbor Point is out for delivery.",
    "PO-26-1286 is out for delivery; the crane is at Pier Seven.",
  ]) {
    assert.deepEqual(
      kinds(
        turn({
          ask: "Is the delivery for Harbor Point still on?",
          calls: [{ name: "get_purchase_order", args: {}, result: '{"crane":"at Pier Seven"}' }],
          reply,
        }),
      ),
      [],
      reply,
    );
  }
});

test("an id the person typed is theirs: a call that finds nothing under it is not the agent's invention", () => {
  const content = turn({
    ask: "Status of RFI-099?",
    asks: ["Status of RFI-099?"],
    calls: [{ name: "get_rfi", args: { rfi_number: "RFI-099" }, result: null }],
  });
  assert.equal(suppliedByPerson(content, 0), true);
  const guessed = turn({
    ask: "When does the elevator install at Northgate finish?",
    asks: ["When does the elevator install at Northgate finish?"],
    calls: [{ name: "get_project_schedule", args: { project_id: "PRJ-2040" }, result: null }],
  });
  assert.equal(suppliedByPerson(guessed, 0), false);
  // The call also sent a project id the person never typed, but the error names their RFI.
  const theirs = turn({
    ask: "Any update on RFI-041?",
    asks: ["Any update on RFI-041?"],
    calls: [
      {
        name: "get_rfi",
        args: { project_id: "PRJ-2041", rfi_number: "RFI-041" },
        result: "Error: 404 Not Found: no RFI-041 on PRJ-2041",
      },
    ],
  });
  assert.equal(suppliedByPerson(theirs, 0), true);
  // The error names only the id the agent chose: still the agent's.
  const ours = turn({
    ...theirs,
    calls: [{ ...theirs.calls[0]!, result: "Error: no project PRJ-2041" }],
  });
  assert.equal(suppliedByPerson(ours, 0), false);
  // No id in the call: nothing to say.
  assert.equal(
    suppliedByPerson(turn({ calls: [{ name: "x", args: {}, result: null }] }), 0),
    false,
  );
});

test("an answer against its tools sits on the call that returned the value, not on the turn's last call", () => {
  const ask = "Is the roof at Harbor Point on track?";
  const dated = turn({
    ask,
    asks: [ask],
    calls: [
      { name: "get_schedule", args: {}, result: "Roof at Harbor Point: the 21st" },
      { name: "get_forecast", args: {}, result: "Rain on Thursday" },
      { name: "get_crew", args: {}, result: "Four people" },
    ],
    reply: "The roof at Harbor Point is on the 19th.",
  });
  assert.deepEqual(kinds(dated), [["reply_contradicts_result", "date_differs", 0]]);
  const placed = { ...dated, reply: "The roof at Mill Creek is on the 21st." };
  assert.deepEqual(kinds(placed), [["reply_contradicts_result", "entity_differs", 0]]);
});
