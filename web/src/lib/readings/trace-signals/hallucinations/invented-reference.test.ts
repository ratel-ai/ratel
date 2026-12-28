import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContentCall } from "@/lib/readings/trace-signals/hallucinations/content-rules";
import {
  inventedReference,
  lookedUpAfter,
} from "@/lib/readings/trace-signals/hallucinations/invented-reference";

/** Every name and id here is invented. */

const call = (args: unknown, result: string | null = null): ContentCall => ({
  name: "get_record",
  args,
  result,
});
const invented = (ask: string, calls: ContentCall[], setup?: string) =>
  inventedReference({ ask, asks: [ask], calls, reply: null, setup }, calls.length - 1);

test("an id with a source in the trace is not the agent's invention, however it is written", () => {
  assert.equal(invented("Status of RFI-099?", [call({ rfi_number: "RFI-099" })]), false);
  assert.equal(invented("Status of rfi 99?", [call({ rfi_number: "RFI-099" })]), false);
  assert.equal(invented("Where is order 8812?", [call({ orderId: 8812 })]), false);
  assert.equal(
    invented("Where is my order?", [call({}, '{"id":"ord_8812"}'), call({ id: "ord_8812" })]),
    false,
  );
  assert.equal(invented("Where is it?", [call({ id: "ord_8812" })], "Order ord_8812"), false);
});

test("an id that is in no message and no earlier result is the agent's", () => {
  assert.equal(invented("Is Northgate on track?", [call({ project_id: "PRJ-2040" })]), true);
  assert.equal(invented("Where is my order?", [call({ id: "ord_8812" })]), true);
  // A short number is looked for as a word of its own.
  assert.equal(invented("We have 120 orders. Where is mine?", [call({ id: 12 })]), true);
  // A later result is no source.
  const content = {
    ask: "Where?",
    asks: ["Where?"],
    calls: [call({ id: "ord_8812" }), call({}, "ord_8812")],
    reply: null,
  };
  assert.equal(inventedReference(content, 0), true);
});

test("the error says which record was not there", () => {
  const args = { project_id: "PRJ-2041", rfi_number: "RFI-041" };
  const ask = "Any update on RFI-041?";
  assert.equal(invented(ask, [call(args, "404: no RFI-041 on PRJ-2041")]), false);
  assert.equal(invented(ask, [call(args, "Error: no project PRJ-2041")]), true);
});

test("a call that sent nothing that names a record says nothing", () => {
  assert.equal(invented("Any open ones?", [call({ status: "open", limit: 20 })]), false);
  assert.equal(invented("Any open ones?", [call({})]), false);
});

test("with no conversation, only the agent's own lookup and retry shows the id was a guess", () => {
  const steps = [
    { ordinal: 1, tool: "get", ok: false },
    { ordinal: 2, tool: "list", ok: true },
    { ordinal: 3, tool: "get", ok: true },
  ];
  assert.equal(lookedUpAfter(steps, 1, "get"), true);
  assert.equal(lookedUpAfter(steps.slice(0, 2), 1, "get"), false);
  // It worked on a second try, with nothing looked up between.
  assert.equal(lookedUpAfter([steps[0]!, steps[2]!], 1, "get"), false);
});

test("an error that names no record is not the agent's when the person gave one of the ids", () => {
  const args = { report_id: "RPT-7731", folder_id: "FLD-20" };
  assert.equal(invented("Open report RPT-7731.", [call(args, "Not found")]), false);
  assert.equal(invented("Open my report.", [call(args, "Not found")]), true);
});

test("a page, a country and a limit are no records", () => {
  const args = { page_number: 1, country_code: "US", name: "Jon Smithe" };
  assert.equal(invented("Look up Jon Smithe in the United States.", [call(args)]), false);
  assert.equal(invented("Where is my order?", [call({ order_number: "88121" })]), true);
});

test("a number the person gave is theirs with a prefix or in another writing", () => {
  const ticket = { ticket_id: "TKT-4521" };
  const error = "Ticket TKT-4521 not found";
  assert.equal(invented("What about ticket 4521?", [call(ticket, error)]), false);
  assert.equal(invented("What about ticket 4512?", [call(ticket, error)]), true);
  assert.equal(invented("What about order ORD-4521?", [call(ticket, error)]), true);
  const phone = { phone_id: "+14155550100" };
  assert.equal(invented("Find the account for (415) 555-0100.", [call(phone)]), false);
  assert.equal(invented("Find the account for (415) 555-0199.", [call(phone)]), true);
});
