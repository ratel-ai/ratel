import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardLook } from "@/lib/contracts/card-look";
import { acceptLine, type CardEvidenceInput, cardEvidence, runSteps } from "./card-evidence";

const card = (over: Partial<CardEvidenceInput> = {}): CardEvidenceInput => ({
  status: "open",
  kind: "notification",
  why: null,
  evidence: [],
  visual: null,
  action: null,
  ...over,
});
const facts = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ label: `Fact ${index + 1}`, value: "1" }));
const WIDGET = {
  type: "widget",
  definition: { title: "Refund latency", query: {}, chart: "line" },
} as const;
const alert = {
  operationId: "change_alert",
  params: { action: "create", alert: { name: "Slow" } },
};

test("the first thing of the order is the body, whatever order the card holds them in", () => {
  const order = [
    { visual: [WIDGET], body: "chart" },
    { visual: [{ type: "fix", fixId: "f1" }], body: "fix" },
    { visual: [{ type: "traces", traceIds: ["t1"] }], body: "run" },
    { visual: [{ type: "eval", evalId: "e1" }], body: "eval" },
    { action: alert, body: "alert" },
    { evidence: facts(1), body: "facts" },
    { why: "It costs money.", body: "reason" },
  ] as const;
  order.forEach(({ body }, first) => {
    const rest = order.slice(first).reverse();
    const input = card({
      visual: rest.flatMap((item) => ("visual" in item ? [...item.visual] : [])) as never,
      action: rest.find((item) => "action" in item)?.action ?? null,
      evidence: [...(rest.find((item) => "evidence" in item)?.evidence ?? [])],
      why: "It costs money.",
    });
    assert.equal(cardEvidence(input)?.body.kind, body);
  });
});

test("in the deck an alert whose query can give a chart shows its rule first, else it keeps its place", () => {
  const measures = [{ measure: "scorer_pass_rate", aggregation: "avg" }];
  const body = (query: unknown, look: CardLook = "deck") =>
    cardEvidence(
      card({
        kind: "proposal",
        visual: [WIDGET, { type: "traces", traceIds: ["t1", "t2"] }] as never,
        action: {
          operationId: "change_alert",
          params: { action: "create", alert: { name: "Polite", query } },
        },
      }),
      { look },
    )?.body.kind;
  assert.equal(body({ kind: "metric", measures }), "alert");
  assert.equal(body({ kind: "metric", measures }, "plain"), "chart");
  assert.equal(body({ kind: "sql", text: "select 1", form: { measures } }), "alert");
  // A text with no form gives one number, not a chart; and a change can leave the query out.
  assert.equal(body({ kind: "sql", text: "select 1" }), "chart");
  assert.equal(body(undefined), "chart");
});

test("a card with only text has no evidence", () => {
  assert.equal(cardEvidence(card()), null);
});

test("one trace is a run, more are a list, each trace one time", () => {
  const traces = (...traceIds: string[]) =>
    cardEvidence(card({ visual: [{ type: "traces", traceIds }] }))?.body;
  assert.deepEqual(traces("t1", "t1"), { kind: "run", traceId: "t1" });
  assert.deepEqual(traces("t1", "t2"), { kind: "runs", traceIds: ["t1", "t2"] });
});

test("a list of facts shows five and counts the rest", () => {
  const plan = cardEvidence(card({ evidence: facts(7) }));
  assert.equal(plan?.facts.length, 5);
  assert.equal(plan?.moreFacts, 2);
  assert.equal(plan?.reads, false);
});

test("a body that is read keeps two facts under it, and is replaced by all of them when the read fails", () => {
  const input = card({ visual: [WIDGET], evidence: facts(3) });
  const plan = cardEvidence(input);
  assert.equal(plan?.title, "Refund latency");
  assert.equal(plan?.reads, true);
  assert.equal(plan?.facts.length, 2);
  const failed = cardEvidence(input, { read: "failed" });
  assert.equal(failed?.body.kind, "facts");
  assert.equal(failed?.facts.length, 3);
});

test("a failed read with nothing else to show says so, and never leaves the half empty", () => {
  const plan = cardEvidence(card({ visual: [WIDGET] }), { read: "failed" });
  assert.deepEqual(plan?.body, { kind: "unread" });
});

test("a call that makes a scorer or a dashboard comes before the facts; any other call after the reason", () => {
  const scorer = {
    operationId: "change_scorer",
    params: {
      action: "create",
      scorer: { name: "Polite", kind: "judge", token: null, tags: ["a", "b"] },
    },
  };
  const plan = cardEvidence(card({ kind: "proposal", action: scorer, evidence: facts(1) }));
  assert.deepEqual(plan?.body, {
    kind: "change",
    rows: [
      { label: "Name", value: "Polite" },
      { label: "Kind", value: "judge" },
      { label: "Tags", value: "a, b" },
    ],
  });
  const memory = { operationId: "save_agent_memory", params: { text: "Keep it short." } };
  assert.equal(
    cardEvidence(card({ kind: "proposal", action: memory, why: "You asked." }))?.body.kind,
    "reason",
  );
  assert.equal(cardEvidence(card({ kind: "proposal", action: memory }))?.body.kind, "change");
});

test("the line under the evidence says what Accept does, only while the card is open", () => {
  const open = { status: "open", action: alert } as const;
  assert.equal(acceptLine(open), "You find it in Monitoring › Alerts.");
  assert.equal(acceptLine({ ...open, status: "resolved" }), null);
  assert.equal(acceptLine({ status: "open", action: null }), null);
  assert.equal(
    acceptLine({ status: "open", action: { operationId: "set_catalog_override", params: {} } }),
    "Accept runs: set catalog override.",
  );
  assert.equal(
    acceptLine({
      status: "open",
      action: { operationId: "decide_fix_request", params: { outcome: "approved" } },
    }),
    "The fix page shows the next step.",
  );
  assert.match(
    acceptLine({
      status: "open",
      action: { operationId: "decide_fix_request", params: { outcome: "handed_off" } },
    }) ?? "",
    /records who handed the fix off/,
  );
});

test("a card of the deck does not say where the result goes, but still what an accept does", () => {
  const inDeck = (operationId: string, params: Record<string, unknown> = {}) =>
    acceptLine({ status: "open", action: { operationId, params } }, "deck");
  assert.equal(acceptLine({ status: "open", action: alert }, "deck"), null);
  assert.equal(inDeck("change_alert", { action: "update" }), null);
  assert.equal(inDeck("set_catalog_override"), "Accept runs: set catalog override.");
  const prompt = { status: "open", action: { operationId: "publish_prompt", params: {} } } as const;
  assert.notEqual(acceptLine(prompt), null);
  assert.equal(acceptLine(prompt, "deck"), acceptLine(prompt), "it changes what the agent gets");
});

test("a run keeps its root and its longest steps, in the order they ran", () => {
  const step = (name: string, durationMs: number, depth = 1) => ({
    id: name,
    name,
    kind: "tool" as const,
    failed: false,
    depth,
    durationMs,
    offsetRatio: 0,
    durationRatio: 0,
  });
  const rows = [step("root", 100, 0), step("a", 5), step("b", 50), step("c", 1), step("d", 40)];
  const shown = runSteps(rows, 3);
  assert.deepEqual(
    shown.steps.map(({ name }) => name),
    ["root", "b", "d"],
  );
  assert.equal(shown.more, 2);
  const failed = rows.map((row) => (row.name === "c" ? { ...row, failed: true } : row));
  assert.deepEqual(
    runSteps(failed, 3).steps.map(({ name }) => name),
    ["root", "b", "c"],
    "a failed step stays, however short",
  );
});
