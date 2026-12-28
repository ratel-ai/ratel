import assert from "node:assert/strict";
import { test } from "node:test";
import { contentFindings } from "@/lib/readings/trace-signals/hallucinations/content-rules";
import { traceContentOf } from "@/lib/readings/trace-signals/hallucinations/trace-content";

const user = (content: string) => ({ role: "user", content });
const says = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const calls = (id: string, name: string, args: unknown) => ({
  role: "assistant",
  content: [{ type: "tool_call", id, name, arguments: args }],
});
const gives = (id: string, result: unknown) => ({
  role: "tool",
  tool_call_id: id,
  content: typeof result === "string" ? result : JSON.stringify(result),
});

const ASK = user("Where is my order ORD-1002?");
const HAND = calls("d", "delegate", { task: "Track ORD-1002" });
const TASK = user("Track ORD-1002");
const LOOK = calls("s", "get_shipment", { order: "ORD-1002" });
const SHIPMENT = gives("s", { shipment_id: "SHP-202", status: "in_transit" });
const helperSaid = (id: string) => `The order is **in transit**.\nTracking number: ${id}.`;

/** The main agent hands off, the helper looks the shipment up and answers, the main agent replies. */
const handoff = (helperId: string, replyId: string) => [
  { messages: [ASK], output: [HAND] },
  { messages: [TASK], output: [LOOK] },
  { messages: [TASK, LOOK, SHIPMENT], output: [says(helperSaid(helperId))] },
  {
    messages: [ASK, HAND, gives("d", { role: "shipping", result: helperSaid(helperId) })],
    output: [says(`Your order is on its way (${replyId}).`)],
  },
];

test("a trace's content is its last model call's, with what every model call's tools returned", () => {
  const content = traceContentOf(handoff("SHP-202", "SHP-202"))!;
  assert.equal(content.ask, "Where is my order ORD-1002?");
  assert.deepEqual(
    content.calls.map(({ name }) => name),
    ["delegate"],
  );
  // The handoff's result is what the helper said, not what a tool returned.
  assert.deepEqual(
    content.returned?.map(({ name }) => name),
    ["get_shipment"],
  );
  assert.equal(traceContentOf([{ messages: null, output: null }]), null);
});

test("a result the reply quotes word for word is still a tool's: only what was said before it is not", () => {
  const text = "The museum opens at nine, ticket MUS-100 is valid all day.";
  const content = traceContentOf([
    { messages: [ASK], output: [calls("m", "get_hours", {})] },
    { messages: [ASK, calls("m", "get_hours", {}), gives("m", text)], output: [says(text)] },
  ])!;
  assert.deepEqual(
    content.returned?.map(({ name }) => name),
    ["get_hours"],
  );
});

test("a short answer that happens to be in a result does not take the result away", () => {
  const content = traceContentOf([
    { messages: [ASK], output: [says("Yes."), LOOK] },
    { messages: [ASK, LOOK, gives("s", { ok: "yes", id: "SHP-202" })], output: [says("Done.")] },
  ])!;
  assert.equal(content.returned?.length, 1);
});

test("an id the helper garbles and the agent repeats is found, on the tool that returned the real one", () => {
  const [finding, ...rest] = contentFindings(traceContentOf(handoff("SPH-202", "SPH-202"))!);
  assert.deepEqual(rest, []);
  assert.deepEqual(
    [finding?.kind, finding?.evidence, finding?.tool, finding?.saidIds],
    ["reply_contradicts_result", "id_differs", "get_shipment", ["SPH-202"]],
  );
  assert.deepEqual(contentFindings(traceContentOf(handoff("SHP-202", "SHP-202"))!), []);
});

test("a call through the gateway goes by the tool it ran", () => {
  const wrapped = calls("s", "invoke_tool", {
    toolId: "get_shipment",
    args: { order: "ORD-1002" },
  });
  const content = traceContentOf([
    { messages: [TASK, wrapped, SHIPMENT], output: [says("It is on its way (SPH-202).")] },
  ])!;
  assert.equal(content.returned?.[0]?.name, "get_shipment");
  assert.equal(contentFindings(content)[0]?.tool, "get_shipment");
});

test("a result that is missing or cut makes the content partial, and a call still to run does not", () => {
  const whole = traceContentOf([
    { messages: [ASK], output: [LOOK] },
    { messages: [ASK, LOOK, SHIPMENT], output: [says("It is on its way.")] },
  ])!;
  assert.equal(whole.partial, undefined);
  for (const result of ['{"id": "SHP-2', "SHP-201, SHP-202, …", "a long log [truncated]"])
    assert.equal(
      traceContentOf([{ messages: [ASK, LOOK, gives("s", result)], output: [says("Here.")] }])!
        .partial,
      true,
      result,
    );
  assert.equal(traceContentOf([{ messages: [ASK, LOOK], output: [says("Here.")] }])!.partial, true);
  // A result that names no call: what it gave is lost.
  assert.equal(
    traceContentOf([
      { messages: [ASK, { role: "tool", content: "SHP-202" }], output: [says("Here.")] },
    ])!.partial,
    true,
  );
  // A runtime's copy of a gateway call, with no id and no result, takes nothing away.
  const copy = calls("", "get_shipment", { order: "ORD-1002" });
  assert.equal(
    traceContentOf([{ messages: [ASK, LOOK, SHIPMENT, copy], output: [says("Here.")] }])!.partial,
    undefined,
  );
});

test("what the agent said in earlier turns is kept apart from this turn's reply", () => {
  const content = traceContentOf([
    {
      messages: [ASK, LOOK, SHIPMENT, says("It is SHP-202."), user("Thanks. And ORD-1003?")],
      output: [says("Let me check.")],
    },
  ])!;
  assert.deepEqual(content.before, ["It is SHP-202."]);
  assert.equal(content.reply, "Let me check.");
});

test("the system prompt is kept beside the messages, and each agent's is a source", () => {
  const calls = [
    {
      messages: [TASK],
      output: [says("On it.")],
      system: [{ type: "text", text: "Queue ESC-100" }],
    },
    { messages: [ASK], output: [says("Here.")], system: "You work on PRJ-2041." },
    { messages: [ASK], output: [says("Here.")], system: "You work on PRJ-2041." },
  ];
  assert.equal(traceContentOf(calls)!.setup, "Queue ESC-100\nYou work on PRJ-2041.");
  assert.equal(traceContentOf([{ messages: [ASK], output: [says("Here.")] }])!.setup, undefined);
});
