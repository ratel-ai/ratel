import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardEvidenceData } from "../card-evidence";
import type { NeedsYouCard } from "../needs-you";
import { cardPicture } from "./choose";

type Input = Parameters<typeof cardPicture>[0];
const card = (over: Partial<NeedsYouCard> = {}): Input => ({
  kind: "notification",
  status: "open",
  why: null,
  evidence: [],
  action: null,
  visual: null,
  ...over,
});
const alert = (operator: string) =>
  card({
    kind: "proposal",
    action: { operationId: "change_alert", params: { alert: { name: "Slow", operator } } },
  });
const fixCard = (fix: object) =>
  card({ visual: [{ type: "fix", fixId: "f" }], fix: { live: null, eval: null, ...fix } as never });
const step = (over: object) => ({
  id: "s",
  name: "lookup",
  kind: "tool" as const,
  failed: false,
  depth: 1,
  durationMs: 10,
  offsetRatio: 0,
  durationRatio: 0.1,
  ...over,
});

test("a fix with a test is a ring: what the fix helps, what passes, what fails", () => {
  const picture = cardPicture(
    fixCard({
      eval: { before: 3, after: 5, total: 7, fixed: 3, regressed: 1, cells: [], more: 0 },
    }),
    null,
  );
  assert.deepEqual(picture, {
    kind: "ring",
    passed: 5,
    cases: ["fixed", "fixed", "fixed", "pass", "pass", "fail", "fail"],
  });
});

test("a simulation does not say which case the fix helps, so no case is marked", () => {
  const picture = cardPicture(
    fixCard({
      eval: { before: 1, after: 2, total: 2, fixed: null, regressed: null, cells: [], more: 0 },
    }),
    null,
  );
  assert.deepEqual(picture, { kind: "ring", passed: 2, cases: ["pass", "pass"] });
});

test("a fix with only its live runs draws their days", () => {
  const points = [2, 0, 4].map((value, day) => ({ day: `2026-12-0${day + 1}`, value }));
  assert.deepEqual(cardPicture(fixCard({ live: { points } }), null), {
    kind: "hills",
    values: [2, 0, 4],
    limit: null,
  });
});

test("an alert draws its metric with the limit, on the side of its rule", () => {
  const data = (values: (number | null)[]) =>
    ({
      kind: "alert",
      threshold: 9,
      chart: { result: { series: [{ values }] } },
    }) as CardEvidenceData;
  for (const side of ["above", "below"] as const) {
    assert.deepEqual(cardPicture(alert(side), data([1, null, 12])), {
      kind: "hills",
      values: [1, null, 12],
      limit: { value: 9, side },
    });
  }
  assert.deepEqual(cardPicture(alert("above"), data([0, null, 0])), { kind: "plain" });
  // The times with no reading before the first one and after the last one are left out.
  assert.deepEqual(cardPicture(alert("above"), data([null, 1, 2, null])), {
    kind: "hills",
    values: [1, 2],
    limit: { value: 9, side: "above" },
  });
});

test("a run draws its steps, not itself, and marks what failed or else what was slowest", () => {
  const run = (steps: object[], slowest: object) =>
    ({ kind: "run", steps, slowest }) as unknown as CardEvidenceData;
  const one = card({ visual: [{ type: "traces", traceIds: ["t"] }] });
  const whole = step({ name: "agent", depth: 0, durationMs: 100, durationRatio: 1 });
  const slow = step({ name: "pay", durationMs: 60, offsetRatio: 0.25, durationRatio: 0.5 });
  const slowest = { name: "pay", durationMs: 60 };
  const marks = (data: CardEvidenceData) => {
    const picture = cardPicture(one, data);
    assert.equal(picture?.kind, "tunnel");
    return picture.kind === "tunnel" ? picture.steps : [];
  };
  assert.deepEqual(marks(run([whole, step({}), slow], slowest)), [
    { from: 0, to: 0.1, marked: false },
    { from: 0.25, to: 0.75, marked: true },
  ]);
  assert.deepEqual(
    marks(run([whole, step({ failed: true }), slow], slowest)).map(({ marked }) => marked),
    [true, false],
  );
  assert.equal(marks(run([whole], slowest)).length, 1);
});

test("an eval counts the cases with a result, and a failed read is a plain", () => {
  const one = card({ visual: [{ type: "eval", evalId: "e" }] });
  const data = (counts: object) => ({ kind: "eval", counts }) as CardEvidenceData;
  assert.deepEqual(cardPicture(one, data({ pass: 1, fail: 1, invalid: 3, open: 0 })), {
    kind: "ring",
    passed: 1,
    cases: ["pass", "fail"],
  });
  assert.deepEqual(cardPicture(one, data({ pass: 0, fail: 0, invalid: 3, open: 0 })), {
    kind: "plain",
  });
  assert.deepEqual(cardPicture(one, null), { kind: "plain" });
  assert.equal(cardPicture(card({ why: "Because" }), null), null);
});
