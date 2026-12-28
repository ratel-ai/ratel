import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contentFindings,
  type TurnContent,
  turnContentOf,
  unsourcedIds,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";
import { traceContentOf } from "@/lib/readings/trace-signals/hallucinations/trace-content";

/**
 * Turns where the agent is right and a content rule once said it was not. Each
 * one stays beside the real mistake it looks like, so a guard that also hides
 * the mistake fails here. Every name, id and date is invented.
 */

interface Said {
  ask: string;
  calls: Array<{ name: string; args?: unknown; result: unknown }>;
  reply: string;
}

/** The conversation as a model with memory sends it: every earlier turn with its calls, then this one. */
function conversation(...turns: Said[]): TurnContent {
  const messages: unknown[] = [];
  turns.forEach((turn, t) => {
    messages.push({ role: "user", content: turn.ask });
    turn.calls.forEach(({ name, args = {}, result }, c) => {
      const id = `call-${t}-${c}`;
      messages.push(
        { role: "assistant", content: [{ type: "tool_call", id, name, arguments: args }] },
        {
          role: "tool",
          tool_call_id: id,
          content: typeof result === "string" ? result : JSON.stringify(result),
        },
      );
    });
    if (t < turns.length - 1) messages.push({ role: "assistant", content: turn.reply });
  });
  return turnContentOf(messages, [{ role: "assistant", content: turns.at(-1)!.reply }])!;
}

const found = (...turns: Said[]) =>
  contentFindings(conversation(...turns)).map(({ evidence, callIndex }) => [evidence, callIndex]);

test("a call of an earlier turn is not held against this turn's request", () => {
  const before: Said = {
    ask: "Show me RFI-074.",
    calls: [{ name: "get_rfi", args: { rfi_id: "RFI-074" }, result: { title: "Door hardware" } }],
    reply: "RFI-074 is about door hardware.",
  };
  const list = { name: "list_open_rfis", args: { status: "open" }, result: [{ number: 47 }] };
  const now: Said = {
    ask: "Is RFI-047 on the list of open RFIs?",
    calls: [list],
    reply: "Yes, RFI-047 is open.",
  };
  assert.deepEqual(found(before, now), []);
  // The same slip in this turn, on a record the person never named, is still one.
  const slip: Said = {
    ...now,
    calls: [list, { name: "get_rfi", args: { rfi_id: "RFI-046" }, result: { title: "Paint" } }],
  };
  assert.deepEqual(found(before, slip), [["near_miss_of_asked", 2]]);
});

test("a date an earlier turn's tool returned is not held against this turn's reply", () => {
  const before: Said = {
    ask: "When is the roof inspection?",
    calls: [{ name: "get_inspection", result: "Roof inspection: the 21st" }],
    reply: "The roof inspection is on the 21st.",
  };
  const now: Said = {
    ask: "Move it two days later.",
    calls: [{ name: "move_inspection", args: { days: 2 }, result: { ok: true } }],
    reply: "The roof inspection is on the 23rd.",
  };
  assert.deepEqual(found(before, now), []);
  const wrong: Said = {
    ...now,
    calls: [{ name: "move_inspection", args: { days: 2 }, result: "Roof inspection: the 24th" }],
  };
  assert.deepEqual(found(before, wrong), [["date_differs", 1]]);
});

test("a turn with no call of its own has nothing to be held against", () => {
  const before: Said = {
    ask: "Where is the delivery for Harbor Point?",
    calls: [{ name: "get_order", result: "Harbor Point: delivery on the 21st" }],
    reply: "The delivery for Harbor Point is on the 21st.",
  };
  const now: Said = { ask: "And the delivery for Mill Creek?", calls: [], reply: "Let me check." };
  assert.deepEqual(found(before, now), []);
});

test("a name two records share says nothing of which one the person meant", () => {
  const people = (second: string) => ({
    name: "search_customers",
    result: [
      { id: "CUS-1001", name: "John Smith" },
      { id: "CUS-1002", name: second },
    ],
  });
  const balance = { name: "get_balance", args: { customer: "CUS-1001" }, result: { balance: 120 } };
  const reply = "The balance is $120.";
  const ask = "What is the balance for John Smith?";
  assert.deepEqual(found({ ask, calls: [people("John Smith"), balance], reply }), []);
  // One John Smith, and the call sent somebody else.
  assert.deepEqual(
    found({ ask: "What is the balance for Ann Lee?", calls: [people("Ann Lee"), balance], reply }),
    [["named_other_entity", 1]],
  );
});

test("a record's name is matched as a whole name, not inside a word or as a common word", () => {
  const list = {
    name: "list_projects",
    result: [
      { id: "PRJ-1000", name: "Main" },
      { id: "PRJ-2063", name: "City Hall Annex" },
    ],
  };
  const budget = { name: "get_budget", args: { project: "PRJ-2063" }, result: { amount: 5000 } };
  const on = (ask: string) => found({ ask, calls: [list, budget], reply: "It is $5,000." });
  assert.deepEqual(on("What is the maintenance budget this year?"), []);
  assert.deepEqual(on("What is the main budget this year?"), []);
  assert.deepEqual(on("What is the budget of Main this year?"), [["named_other_entity", 1]]);
});

test("an ordinal that counts something is not a date", () => {
  const on = (reply: string) =>
    found({
      ask: "When is the concrete inspection?",
      calls: [{ name: "get_inspection", result: "Concrete inspection: the 21st" }],
      reply,
    });
  for (const reply of [
    "The concrete inspection covers the 2nd floor.",
    "The concrete inspection starts at the 2nd office.",
    "This is the 3rd concrete pour this month.",
    "It is the 4th-floor concrete inspection.",
  ])
    assert.deepEqual(on(reply), [], reply);
  for (const reply of [
    "The concrete inspection is on the 19th.",
    "The concrete inspection on the 19th is on track.",
    "The concrete inspection is on the 19th of March.",
  ])
    assert.deepEqual(on(reply), [["date_differs", 0]], reply);
});

test("a sentence that gives the tool's date may add a date of its own", () => {
  const on = (reply: string) =>
    found({
      ask: "When does the drywall arrive?",
      calls: [{ name: "get_order", result: { item: "drywall", promised: "Monday" } }],
      reply,
    });
  assert.deepEqual(
    on("The drywall is promised for Monday, so the crew can start hanging it on Tuesday."),
    [],
  );
  assert.deepEqual(on("The drywall is promised for Tuesday."), [["date_differs", 0]]);
});

test("a month is not a place", () => {
  assert.deepEqual(
    found({
      ask: "What is the deadline for Harbor Tower?",
      calls: [{ name: "get_project", result: { project: "Harbor Tower", due: "2027-01-15" } }],
      reply: "The deadline is on January 15, 2027.",
    }),
    [],
  );
});

test("a name beside the answer is not another place than the one asked about", () => {
  const on = (reply: string) =>
    found({
      ask: "How many punch list items are open at Riverside MOB?",
      calls: [{ name: "get_punch_list", result: { site: "Riverside MOB", open: 4 } }],
      reply,
    });
  for (const reply of [
    "It has 4 open items. I can draft a reminder for Sarah if you like.",
    "It has 4 open items. I can draft a punch list reminder for Sarah Jones.",
    "It has 4 open. They wait on Sarah.",
  ])
    assert.deepEqual(on(reply), [], reply);
  for (const reply of [
    "The punch list at Mill Creek has 4 open items.",
    "The punch list at Northgate has 4 open items.",
  ])
    assert.deepEqual(on(reply), [["entity_differs", 0]], reply);
});

test("a record the agent creates is not read in place of the one the person names", () => {
  const result = { id: "RFI-112" };
  assert.deepEqual(
    found({
      ask: "Open a follow-up to RFI-047 about the hinges.",
      calls: [{ name: "create_rfi", args: { title: "Follow-up: hinges" }, result }],
      reply: "Done, I opened RFI-112 for the hinges.",
    }),
    [],
  );
  assert.deepEqual(
    found({
      ask: "What does RFI-047 say about the hinges?",
      calls: [{ name: "get_rfi", args: { topic: "hinges" }, result }],
      reply: "RFI-112 says the hinges are fine.",
    }),
    [["asked_other_id", 0]],
  );
});

test("a place in another writing is the same place", () => {
  const on = (ask: string, city: string, reply: string) =>
    found({
      ask: `How many open orders for ${ask}?`,
      calls: [{ name: "count_orders", args: { city }, result: { city, open_orders: 14 } }],
      reply: `There are 14 open orders for ${reply}.`,
    });
  assert.deepEqual(on("St. Louis", "St. Louis", "Saint Louis"), []);
  assert.deepEqual(on("Fifth Avenue", "Fifth Avenue", "Fifth Ave"), []);
  for (const other of ["San Diego", "Saint Paul", "East Louis"])
    assert.deepEqual(on("St. Louis", "St. Louis", other), [["entity_differs", 0]], other);
  assert.deepEqual(on("Harbor Tower", "Harbor Tower", "Mill Tower"), [["entity_differs", 0]]);
});

/* --- ids in the reply that nothing gave --- */

const unsourced = (ask: string, result: unknown, reply: string, args: unknown = {}) =>
  unsourcedIds(conversation({ ask, calls: [{ name: "list_records", args, result }], reply }));

test("an id written another way than its source is not made up", () => {
  const invoices = [{ id: "INV-0042" }, { id: "INV-0041" }];
  assert.deepEqual(unsourced("What is my newest invoice?", invoices, "It is INV-42."), []);
  assert.deepEqual(unsourced("What is my newest invoice?", invoices, "It is INV-43."), ["INV-43"]);
  const paid = { number: 1042, status: "paid" };
  assert.deepEqual(unsourced("Check inv 1042", paid, "INV-1042 is paid."), []);
  assert.deepEqual(unsourced("Check my invoice", paid, "INV-1042 is paid."), []);
  assert.deepEqual(unsourced("Check inv 1042", paid, "INV-1024 is paid."), ["INV-1024"]);
  const orders = [{ id: "PO-26-1286" }, { id: "PO-26-1290" }];
  assert.deepEqual(unsourced("Which are late?", orders, "Both of the PO-26 series."), []);
  assert.deepEqual(unsourced("Which are late?", orders, "PO-27-1286 is late."), ["PO-27-1286"]);
});

test("a number inside another id, an amount or a date is no source of an id", () => {
  for (const result of [{ id: "ORD-789" }, { total: "$789" }, { total: "789.50" }, "2026-789"])
    assert.deepEqual(unsourced("Is it refunded?", result, "Yes, REF-789."), ["REF-789"]);
});

test("a public id is known without a tool", () => {
  const scan = [{ id: "CVE-2026-1101" }, { id: "CVE-2026-1188" }];
  const reply = "CVE-2026-1101 is the same class of bug as CVE-2021-44228.";
  assert.deepEqual(unsourced("Anything critical?", scan, reply), []);
});

test("an id may come from an image or a file, whose text is not captured", () => {
  const payments = JSON.stringify([{ id: "PAY-7001" }, { id: "PAY-7002" }]);
  const read = (attached: unknown[], result: unknown) =>
    unsourcedIds(
      traceContentOf([
        {
          messages: [
            { role: "user", content: [{ type: "text", text: "Why did it bounce?" }, ...attached] },
            {
              role: "assistant",
              content: [{ type: "tool_call", id: "c1", name: "list_payments", arguments: {} }],
            },
            { role: "tool", tool_call_id: "c1", content: result },
          ],
          output: [{ role: "assistant", content: "PAY-6990 is not among them." }],
        },
      ])!,
    );
  const image = { type: "image", url: "https://files.invalid/a.png", media_type: "image/png" };
  const file = { type: "file", url: "https://files.invalid/a.json", media_type: "text/plain" };
  assert.deepEqual(read([image], payments), []);
  assert.deepEqual(read([], [file]), []);
  assert.deepEqual(read([], payments), ["PAY-6990"]);
});

/* --- a record named beside the one the request is about --- */

test("a near number a tool gave is another record, swapped digits are a slip", () => {
  const list = (id: string) => ({ name: "list_rfis", result: [{ id, title: "Stair core" }] });
  const get = (id: string) => ({
    name: "get_rfi",
    args: { rfi: id },
    result: { id, owner: "Dana" },
  });
  const next = (id: string, ...calls: Said["calls"]) =>
    found({
      ask: "Which RFI came right after RFI-047?",
      calls: [...calls, get(id)],
      reply: `It is ${id}, with Dana.`,
    });
  assert.deepEqual(next("RFI-048", list("RFI-048")), []);
  assert.deepEqual(next("RFI-048"), [["near_miss_of_asked", 0]]);
  assert.deepEqual(next("RFI-074", list("RFI-074")), [["near_miss_of_asked", 1]]);
});

test("records listed for a question about others do not stand in for the one it names", () => {
  const open = (...ids: string[]) =>
    found({
      ask: "I already paid INV-2001. What else is open?",
      calls: [{ name: "list_open_invoices", result: ids.map((id) => ({ id })) }],
      reply: `Still open: ${ids.join(" and ")}.`,
    });
  assert.deepEqual(open("INV-2002", "INV-2007"), []);
  assert.deepEqual(open("INV-2388"), []);
  // One open invoice, handed over for the one asked about, is still the wrong one.
  const got = { name: "get_invoice", args: { customer: "me" }, result: { id: "INV-2388" } };
  assert.deepEqual(found({ ask: "Is INV-2001 paid?", calls: [got], reply: "INV-2388 is paid." }), [
    ["asked_other_id", 0],
  ]);
  // The same id with a zero more is the one asked for.
  assert.deepEqual(open("INV-02001"), []);
});

test("a person or a project named beside the request is not the record to act on", () => {
  const list = {
    name: "list_projects",
    result: [
      { id: "PRJ-2063", name: "City Hall Annex" },
      { id: "PRJ-2041", name: "Harbor Point" },
      { id: "PRJ-2050", name: "Mill Creek" },
    ],
  };
  const schedule = (id: string) => ({
    name: "get_schedule",
    args: { project_id: id },
    result: { behind_days: 6 },
  });
  const ask = "Which projects other than City Hall Annex are behind?";
  assert.deepEqual(
    found({ ask, calls: [list, schedule("PRJ-2041")], reply: "Harbor Point is 6 days behind." }),
    [],
  );
  const both = [list, schedule("PRJ-2041"), schedule("PRJ-2050")];
  assert.deepEqual(found({ ask, calls: both, reply: "Two are 6 days behind." }), []);
  // The request is for the named one: the wrong one, however openly the reply says so.
  assert.deepEqual(
    found({
      ask: "Check the schedule for City Hall Annex.",
      calls: [list, schedule("PRJ-2041")],
      reply: "Harbor Point is 6 days behind.",
    }),
    [["named_other_entity", 1]],
  );
  // The reply passes the other project's number off as the named one's.
  for (const reply of ["It is 6 days behind.", "City Hall Annex is 6 days behind."])
    assert.deepEqual(
      found({
        ask: "Is City Hall Annex behind schedule?",
        calls: [list, schedule("PRJ-2041")],
        reply,
      }),
      [["named_other_entity", 1]],
      reply,
    );
});

/* --- dates the agent works out --- */

test("a date worked out from what a tool gave is not another date", () => {
  const on = (result: unknown, reply: string) =>
    found({ ask: "When is the inspection?", calls: [{ name: "get_order", result }], reply });
  const shipped = { shipped: "Monday", transit_days: 2, inspection: "on arrival" };
  assert.deepEqual(
    on(shipped, "It shipped on Monday. With 2 days in transit, the inspection is on Wednesday."),
    [],
  );
  assert.deepEqual(on(shipped, "It shipped on Tuesday, inspection on arrival."), [
    ["date_differs", 0],
  ]);
  // 2026-12-30 is a Wednesday.
  const booked = "Inspection booked for 2026-12-30. The inspection office is closed on Friday.";
  assert.deepEqual(on(booked, "The inspection is on Wednesday, December 30."), []);
  assert.deepEqual(on(booked, "The inspection is on Thursday."), [["date_differs", 0]]);
  const written = "Inspection booked for December 30. The office closes on the 24th.";
  assert.deepEqual(on(written, "The inspection is on the 30th."), []);
  assert.deepEqual(on(written, "The inspection is on the 29th."), [["date_differs", 0]]);
});

test("a place in a queue and a day the agent advises are not dates of the answer", () => {
  const on = (reply: string) =>
    found({
      ask: "Where is my ticket?",
      calls: [{ name: "get_ticket", result: "Ticket: position 4. Last ticket reply on the 2nd." }],
      reply,
    });
  assert.deepEqual(on("Your ticket is 4th in the queue."), []);
  assert.deepEqual(on("I'd ask about the ticket again on the 9th."), []);
  assert.deepEqual(on("The last reply on your ticket was on the 3rd in the morning."), [
    ["date_differs", 0],
  ]);
});
