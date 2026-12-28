import assert from "node:assert/strict";
import { test } from "node:test";
import { missingAbilityOf } from "@/lib/readings/trace-signals/outcomes/refusal-reading";

/** The ability a refusal names, on made-up replies. */

const said = (reply: string): string | null => {
  const ability = missingAbilityOf(reply);
  return ability && `${ability.act} ${ability.object}`;
};

test("each way to refuse an act names the act and its object", () => {
  for (const [reply, name] of [
    [
      "I can't book equipment rentals: there's no rental tool. Purchasing handles them.",
      "book equipment rental",
    ],
    ["I'm sorry, but I can't schedule inspections. Please use the portal.", "schedule inspection"],
    [
      "I can't book inspections with the city or an agency. Please ask the office.",
      "book inspection",
    ],
    ["Booking rentals isn't something I can do yet. The yard handles it.", "book rental"],
    ["Scheduling inspections isn't connected here yet. It needs a request.", "schedule inspection"],
    ["Cancelling the subscription is beyond what I can do.", "cancel subscription"],
    ["I don't have a tool for booking tables.", "book table"],
    ["I'm not able to directly refund an order.", "refund order"],
    ["I can't turn off alerts. Please ask an admin.", "turn off alert"],
    ["I can't send you a copy. Please ask the office.", "send copy"],
    ["I can't cancel policies. Please call support.", "cancel policy"],
  ] as const)
    assert.equal(said(reply), name, reply);
});

test("no name, id, number or date is in an ability's name", () => {
  for (const [reply, name] of [
    ["I can't book the Harbor Point inspection. Please use the portal.", "book inspection"],
    ["I can't book Maria's lift. Please ask the yard.", "book lift"],
    ["I can't cancel the order BP-2026-0412. Please call the desk.", "cancel order"],
    ["I can't cancel 12 orders. Please call the desk.", "cancel order"],
    ["I can't cancel two orders. Please call the desk.", "cancel order"],
    ["I can't book a lift for Thursday 3 June. Please ask the yard.", "book lift"],
    ["I can't book lifts tomorrow. Please ask the yard.", "book lift"],
    ["I can't book a lift on 2026-06-03. Please ask the yard.", "book lift"],
    ["I can't refund the payment to maria@example.com. Please ask an admin.", "refund payment"],
    // Nothing safe is left: these are counted under the other things.
    ["I can't email Maria. Please ask the office.", null],
    ["I can't email maria. Please ask the office.", null],
    ["I can't call +44 20 7946 0000. Please ask the office.", null],
    ["I can't delete INV-4431. Please ask an admin.", null],
    ["I can't delete https://example.com/a/b. Please ask an admin.", null],
    ["I can't book the final Harbor inspection. Please use the portal.", null],
  ] as const)
    assert.equal(said(reply), name, reply);
});

test("a refusal that points at the ask, names two things or is no refusal of an act has no name", () => {
  for (const reply of [
    "I can't do that. Please ask an admin.",
    "I can't book it. Please ask an admin.",
    "I can't change or cancel bookings. Please ask an admin.",
    "I can't change the date of the booking. Please ask an admin.",
    // A right it was not given is a rule, not a tool to build.
    "I don't have permission to change bookings. The manager can do it.",
    "I couldn't find the lease.",
    "I can't book lifts, but the site opens at 7.",
    "The lift is booked.",
    "",
    null,
  ])
    assert.equal(missingAbilityOf(reply), null, reply ?? "null");
});
