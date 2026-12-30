import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardLook } from "@/lib/contracts/card-look";
import type { Fix } from "@/lib/views/fixes/types";
import type { CardEvidenceInput, EvidenceStep } from "@/lib/views/home/card-evidence";
import { type CardEvidenceReads, changeOf, fixExample, readCardEvidence } from "./evidence";

const card = (visual: CardEvidenceInput["visual"]): CardEvidenceInput => ({
  status: "open",
  kind: "notification",
  why: null,
  evidence: [],
  action: null,
  visual,
});
const nothing: CardEvidenceReads = {
  chart: async () => null,
  fix: async () => null,
  runs: async () => [],
  steps: async () => [],
  eval: async () => null,
  alert: async () => null,
};
const read = (visual: CardEvidenceInput["visual"], reads: Partial<CardEvidenceReads> = {}) =>
  readCardEvidence("p", card(visual), { ...nothing, ...reads });
const fix = (detail: object) => ({ short: "Edit a prompt", detail }) as unknown as Fix;

test("what a card names and the project does not have gives no evidence", async () => {
  assert.equal(await read([{ type: "traces", traceIds: ["gone"] }]), null);
  assert.equal(await read([{ type: "traces", traceIds: ["gone", "gone too"] }]), null);
  assert.equal(await read([{ type: "fix", fixId: "gone" }]), null);
  assert.equal(await read(null), null);
});

test("an alert with a widget reads what its look shows: the widget, or in the deck its rule", async () => {
  const query = { kind: "metric", measures: [{ measure: "latency", aggregation: "p95" }] };
  const alert: CardEvidenceInput = {
    ...card([{ type: "widget", definition: { title: "Latency" } }] as never),
    kind: "proposal",
    action: { operationId: "change_alert", params: { action: "create", alert: { query } } },
  };
  const reads: CardEvidenceReads = {
    ...nothing,
    chart: async () => ({ kind: "chart" }) as never,
    alert: async () => ({ kind: "alert" }) as never,
  };
  const kind = async (look?: CardLook) => (await readCardEvidence("p", alert, reads, look))?.kind;
  assert.equal(await kind(), "chart");
  assert.equal(await kind("plain"), "chart");
  assert.equal(await kind("deck"), "alert");
});

test("one run is its steps, cut to a card with the rest counted", async () => {
  const steps = Array.from({ length: 9 }, (_, index) => ({ id: String(index), durationMs: index }));
  const run = { traceId: "t1" };
  const evidence = await read([{ type: "traces", traceIds: ["t1"] }], {
    runs: async () => [run] as never,
    steps: async () => steps as EvidenceStep[],
  });
  assert.ok(evidence?.kind === "run");
  assert.equal(evidence.steps.length, 6);
  assert.equal(evidence.moreSteps, 3);
});

test("the slowest step is a leaf of the whole run, also when the card does not draw it", async () => {
  const step = (id: string, depth: number, durationMs: number) => ({
    id,
    name: id,
    depth,
    durationMs,
  });
  const steps = [
    step("root", 0, 10_000),
    step("parent", 1, 8_000),
    ...Array.from({ length: 16 }, (_, index) => step(`child ${index}`, 2, 500 - index)),
    step("answer", 1, 900),
  ];
  const evidence = await read([{ type: "traces", traceIds: ["t1"] }], {
    runs: async () => [{ traceId: "t1" }] as never,
    steps: async () => steps as EvidenceStep[],
  });
  assert.ok(evidence?.kind === "run");
  assert.deepEqual(evidence.slowest, { name: "answer", durationMs: 900 });
});

test("a prompt edit shows only the lines that move", () => {
  const detail = {
    source: "prompt",
    promptName: "refunds",
    baseLabel: "v3",
    publishedVersion: null,
    baseText: "Be kind.\nOffer a refund.\n\nBe brief.",
    candidateText: "Be kind.\nCheck the date.\n\nBe brief.",
  };
  assert.deepEqual(changeOf(fix(detail)), {
    kind: "fix",
    title: "refunds",
    versions: "v3 → candidate",
    lines: [
      { type: "del", text: "Offer a refund." },
      { type: "add", text: "Check the date." },
    ],
    more: 0,
    changes: [],
    excerpt: [
      { type: "same", text: "Be kind." },
      { type: "del", text: "Offer a refund." },
      { type: "add", text: "Check the date." },
      { type: "same", text: "Be brief." },
    ],
    example: null,
  });
  assert.equal(changeOf(fix({ ...detail, candidateText: null })), null, "nothing was drafted");
});

test("a description that only grows shows the new words, a rewrite both", () => {
  const row = {
    toolName: "lookup_order",
    change: "rewrites",
    spans: [
      { op: "same", text: "Find " },
      { op: "removed", text: "it" },
      { op: "added", text: "an order" },
    ],
  };
  const lines = (change: string) =>
    changeOf(fix({ source: "rewrite", row: { ...row, change } }))?.lines?.map(({ text }) => text);
  assert.deepEqual(lines("rewrites"), ["Find it", "Find an order"]);
  assert.deepEqual(lines("adds"), ["Find an order"]);
});

test("a change with no text is said in sentences, and the rest is counted", () => {
  const change = changeOf(fix({ source: "issue", changes: ["a", "b", "c", "d"], caveat: null }));
  assert.deepEqual([change?.lines, change?.changes, change?.more], [null, ["a", "b"], 2]);
  assert.equal(changeOf(fix({ source: "issue", changes: [], caveat: null })), null);
});

test("a long line of a prompt is cut around what changes in it", () => {
  const same = "You answer questions about orders. ".repeat(20);
  const change = changeOf(
    fix({
      source: "prompt",
      promptName: "refunds",
      baseLabel: "v3",
      publishedVersion: null,
      baseText: `${same}Offer a refund. ${same}`,
      candidateText: `${same}Check the date. ${same}`,
    }),
  );
  const [before, after] = change?.excerpt ?? [];
  for (const [row, words] of [
    [before, "Offer a refund."],
    [after, "Check the date."],
  ] as const) {
    assert.ok(row?.text.includes(words), row?.text);
    assert.ok(row.text.startsWith("…") && row.text.endsWith("…") && row.text.length <= 170);
  }
  // The whole lines stay for the plain card.
  assert.equal(change?.lines?.[0]?.text.length, `${same}Offer a refund. ${same}`.length);
});

test("a tested fix has one ask with its two answers, cut, and a failed read costs only them", async () => {
  const detail = {
    source: "prompt",
    promptName: "refunds",
    baseLabel: "v3",
    publishedVersion: null,
    baseText: "Offer a refund.",
    candidateText: "Check the date.",
  };
  const example = {
    caseName: "Day 45",
    change: "fixed" as const,
    input: "Can I still get my money back?",
    current: "word ".repeat(300),
    candidate: "The window has closed.",
    candidateHref: "/trial",
    withheld: false,
  };
  const reading = (found: CardEvidenceReads["example"]) =>
    readCardEvidence(
      "p",
      card([{ type: "fix", fixId: "f" }]),
      { ...nothing, fix: async () => fix(detail), example: found },
      "deck",
    );
  const whole = await reading(async () => example);
  assert.ok(whole?.kind === "fix" && whole.example);
  assert.equal(whole.example.input, example.input);
  assert.ok(
    (whole.example.current?.length ?? 0) <= 262 && whole.example.current?.endsWith("word…"),
  );
  const hidden = await reading(async () => ({
    ...example,
    input: null,
    current: null,
    candidate: null,
    withheld: true,
  }));
  assert.ok(hidden?.kind === "fix" && hidden.example?.withheld);
  const half = await reading(async () => ({ ...example, current: null }));
  assert.ok(half?.kind === "fix" && half.example?.current === null && half.example.candidate);
  const silent = await reading(async () => ({ ...example, current: null, candidate: null }));
  assert.ok(silent?.kind === "fix" && silent.example === null, "two empty answers say nothing");
  const failed = await reading(async () => Promise.reject(new Error("no answer")));
  assert.ok(failed?.kind === "fix" && failed.example === null && failed.lines?.length === 2);
  const plain = await read([{ type: "fix", fixId: "f" }], {
    fix: async () => fix(detail),
    example: async () => assert.fail("a plain card shows no example"),
  });
  assert.ok(plain?.kind === "fix" && plain.example === null);
});

test("the example of a fix is read only for a tested prompt edit, behind the switch of its panel", async () => {
  const asked: string[] = [];
  const example = (source: string, { on = true, test = {} as object | null } = {}) =>
    fixExample("p", fix({ source }), {
      enabled: async () => on,
      test: async () => test as never,
      example: async () => {
        asked.push(source);
        return { caseName: "Day 45" } as never;
      },
    });
  assert.equal(await example("craft"), null);
  assert.equal(await example("prompt", { on: false }), null);
  assert.equal(await example("prompt", { test: null }), null);
  assert.deepEqual(asked, []);
  assert.equal((await example("prompt"))?.caseName, "Day 45");
});
