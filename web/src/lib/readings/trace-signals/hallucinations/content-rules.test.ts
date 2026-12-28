import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contentFindings,
  garbledId,
  idsIn,
  nearMiss,
  type TurnContent,
  turnContentOf,
  unsourcedIds,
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
  assert.deepEqual(idsIn("due Dec-16 or MAR-04"), [], "a day is no id");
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

test("a date is held against the reply only from a tool that returned one about the same thing", () => {
  const ask = "How is the new customer doing?";
  const reply = "They paid today. It is the lead from Wednesday.";
  const on = (calls: TurnContent["calls"]) => kinds(turn({ ask, asks: [ask], calls, reply }));
  // The agent's own note, sent back by the tool that kept it.
  const reason = "Saturday morning, one small lead. Nothing worth a message.";
  assert.deepEqual(
    on([{ name: "skip", args: { reason }, result: JSON.stringify({ quiet: true, reason }) }]),
    [],
  );
  // A tool that returned a day of something else.
  assert.deepEqual(on([{ name: "get_calendar", args: {}, result: '{"holiday":"Friday"}' }]), []);
  // A tool that returned the lead's day.
  assert.deepEqual(
    on([{ name: "get_lead", args: {}, result: '{"lead":"Acme","since":"Friday"}' }]),
    [["reply_contradicts_result", "date_differs", 0]],
  );
  // What the agent was told before the conversation is known too.
  assert.deepEqual(
    kinds(
      turn({
        ask,
        reply,
        setup: "The last lead came on Wednesday.",
        calls: [{ name: "get_lead", args: {}, result: '{"lead":"Acme","since":"Friday"}' }],
      }),
    ),
    [],
  );
});

test("a place is held against the reply only when a tool returned something about it", () => {
  const ask = "Say hello and tell me what design shop you see for Maple Studio";
  const reply = "Hey! A design shop in Oak Harbor with no fixed contracts is a good story.";
  const on = (result: string) =>
    kinds(turn({ ask, asks: [ask], calls: [{ name: "send_sticker", args: {}, result }], reply }));
  assert.deepEqual(on('{"ok":true,"url":"https://img.example/hello.gif"}'), []);
  assert.deepEqual(on('{"kind":"design shop"}'), [
    ["reply_contradicts_result", "entity_differs", 0],
  ]);
});

test("the agent's setup is kept beside the conversation", () => {
  const content = turnContentOf(
    [{ role: "system", content: "Work on PRJ-7." }],
    [{ role: "assistant", content: "Ready." }],
  );
  assert.equal(content?.setup, "Work on PRJ-7.");
});

test("a garbled id: the same number under letters one slip away, that nothing else gave", () => {
  const read = (reply: string, over: Partial<TurnContent> = {}) =>
    garbledId({
      ask: "Where is it?",
      asks: ["Where is it?"],
      calls: [{ name: "get_shipment", args: { order: "ORD-7" }, result: '{"id":"SHP-202"}' }],
      reply,
      ...over,
    });
  assert.deepEqual(read("It is SPH-202."), {
    said: "SPH-202",
    returned: "SHP-202",
    tool: "get_shipment",
  });
  assert.equal(read("It is SHQ-202.")?.said, "SHQ-202");
  // The right one, another number, other letters, or both ids: not a slip.
  for (const fine of ["It is SHP-202.", "SPH-203", "REF-202", "SHP-220", "SHP-202, once SPH-202"])
    assert.equal(read(fine), null, fine);
  // The person, the setup or a call gave it.
  assert.equal(read("SPH-202", { asks: ["Is SPH-202 mine?"] }), null);
  assert.equal(read("SPH-202", { setup: "Test parcels: SPH-202" }), null);
  // Two letters are too few to call it a slip.
  const orders = [{ name: "get_order", args: {}, result: '{"id":"SO-1001"}' }];
  assert.equal(read("PO-1001", { calls: orders }), null);
  // An id the tool only says back is not one it gave.
  const echo = [{ name: "find", args: { q: "SHP-202" }, result: "No parcel SHP-202" }];
  assert.equal(read("SPH-202", { calls: echo }), null);
});

test("an id nothing gave: not one from a message, a result, an earlier reply, or a result that is not whole", () => {
  const read = (reply: string, over: Partial<TurnContent> = {}) =>
    unsourcedIds({
      ask: "Refund me.",
      asks: ["Refund ORD-7."],
      calls: [{ name: "refund", args: { order: "ORD-7" }, result: '{"error":"over the limit"}' }],
      reply,
      ...over,
    });
  assert.deepEqual(read("Done, your refund is REF-789 for ORD-7."), ["REF-789"]);
  assert.deepEqual(read("Your refund for ORD-7 needs approval."), []);
  assert.deepEqual(read("REF-789", { before: ["Your refund is REF-789."] }), []);
  assert.deepEqual(read("REF-789", { partial: true }), []);
  assert.deepEqual(read("REF-789", { calls: [] }), []);
});
