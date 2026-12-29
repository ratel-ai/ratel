import assert from "node:assert/strict";
import { test } from "node:test";
import type { HarnessShipmentRow } from "./schema";
import { type LiveScores, loadLiveTrack, trackOf, trackPlan } from "./track";

const DAY = 86_400_000;
const SHIPPED = new Date("2026-12-10T00:00:00Z");
const later = (days: number) => new Date(SHIPPED.getTime() + days * DAY);
const RUN = { promptName: "support", baseVersion: 3 };
const ARMS = [
  { arm: "baseline" as const, passRate: 0.4 },
  { arm: "prompt" as const, passRate: 0.7 },
  { arm: "playbook" as const, passRate: 0.5 },
  { arm: "both" as const, passRate: 0.8 },
];

function shipment(
  kind: "prompt" | "playbook",
  days = 0,
  over: Partial<HarnessShipmentRow> = {},
): HarnessShipmentRow {
  return {
    id: kind,
    projectId: "p",
    candidateId: kind,
    kind,
    version: kind === "prompt" ? 4 : 1,
    shippedBy: "user-1",
    shippedAt: later(days),
    endedAt: null,
    ...over,
  };
}

/** Passed and runs before the ship, and after it. */
function scores(before: [number, number], after: [number, number]): LiveScores {
  const side = ([passed, runs]: [number, number]) => ({
    passed,
    runs,
    passRate: runs > 0 ? passed / runs : null,
  });
  const sides = { before: side(before), after: side(after) };
  return { total: sides, scorers: [{ id: "s", name: "Resolved", ...sides }], afterAny: after[1] };
}

function track(live: LiveScores, days = 1) {
  const plan = trackPlan(RUN, [shipment("prompt")], later(days));
  assert.ok(plan);
  return trackOf(plan, ARMS, live, later(days));
}

test("20 runs after the ship give the measure beside the prediction: better or worse", () => {
  const better = track(scores([40, 100], [18, 20]));
  assert.equal(better.verdict, "better");
  assert.deepEqual(better.predicted, { before: 0.4, after: 0.7 });
  assert.deepEqual([better.measured?.before.passRate, better.measured?.after.passRate], [0.4, 0.9]);
  const worse = track(scores([80, 100], [6, 20]));
  assert.equal(worse.verdict, "worse");
  assert.match(worse.message, /Worse/);
});

test("before 20 runs and 7 days there is not enough data and no measured rate", () => {
  const early = track(scores([40, 100], [19, 19]), 6.9);
  assert.deepEqual([early.verdict, early.measured, early.runs], ["not_enough_data", null, 19]);
  assert.match(early.message, /^Not enough data\. 19 of 20 scored runs/);
  assert.deepEqual(early.predicted, { before: 0.4, after: 0.7 });
  // After 7 days, the same runs give the measure.
  const due = track(scores([40, 100], [19, 19]), 7);
  assert.equal(due.verdict, "better");
  assert.equal(due.measured?.after.runs, 19);
});

test("a difference that chance can make is not enough data, with the measure", () => {
  const close = track(scores([40, 100], [10, 20]));
  assert.equal(close.verdict, "not_enough_data");
  assert.equal(close.measured?.after.passRate, 0.5);
  assert.match(close.message, /Chance alone/);
});

test("no runs, or no scorer from before the ship, says so", () => {
  assert.match(track(scores([40, 100], [0, 0]), 8).message, /no scored runs/);
  const noBefore = { ...scores([0, 0], [0, 0]), afterAny: 30 };
  const answer = track(noBefore);
  assert.deepEqual([answer.verdict, answer.measured], ["not_enough_data", null]);
  assert.match(answer.message, /No scorer has a pass or a fail from the 7 days before/);
});

test("the plan compares 7 days on each side, by prompt version only for a prompt", () => {
  assert.equal(trackPlan(RUN, [], later(1)), null);
  const prompt = trackPlan(RUN, [shipment("prompt")], later(30));
  assert.deepEqual(prompt, {
    arm: "prompt",
    before: { from: later(-7), to: SHIPPED },
    after: { from: SHIPPED, to: later(7) },
    prompt: { name: "support", before: 3, after: 4 },
  });
  const playbook = trackPlan(RUN, [shipment("playbook", 0, { endedAt: later(2) })], later(30));
  assert.deepEqual([playbook?.prompt, playbook?.after.to], [null, later(2)]);
});

test("both candidates of a run live are one change, but not a playbook that ended first", () => {
  const both = trackPlan(RUN, [shipment("playbook", 1), shipment("prompt")], later(3));
  assert.deepEqual(
    [both?.arm, both?.before.to, both?.after.from, both?.after.to],
    ["both", SHIPPED, later(1), later(3)],
  );
  const replaced = shipment("playbook", 0, { endedAt: later(1) });
  const alone = trackPlan(RUN, [replaced, shipment("prompt", 2)], later(3));
  assert.deepEqual([alone?.arm, alone?.before.to], ["prompt", later(2)]);
});

test("a playbook that is approved again compares with the time that it was away", () => {
  const first = shipment("playbook", 0, { endedAt: later(3) });
  const again = shipment("playbook", 5, { id: "again", version: 2, endedAt: later(6) });
  const plan = trackPlan(RUN, [again, first], later(30));
  assert.deepEqual(plan?.before, { from: later(3), to: later(5) });
  assert.deepEqual(plan?.after, { from: later(5), to: later(6) });
});

test("a failed read of the scores does not throw", async () => {
  const run = { ...RUN, id: "r", projectId: "p" } as Parameters<typeof loadLiveTrack>[0];
  const deps = {
    db: null as never,
    now: () => later(1),
    scores: async () => {
      throw new Error("ClickHouse is away");
    },
  };
  assert.equal(await loadLiveTrack(run, [shipment("prompt")], [], deps), "unavailable");
  assert.equal(await loadLiveTrack(run, [], [], deps), null);
});
