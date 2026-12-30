import assert from "node:assert/strict";
import { test } from "node:test";
import { historyOf, type RoundEnd, statusOf } from "./history";
import type { HarnessDecisionRow, HarnessLiveTextRow } from "./schema";

const decision = (day: string, over: Partial<HarnessDecisionRow>): HarnessDecisionRow =>
  ({
    id: `d-${day}`,
    day,
    decidedAt: new Date(`${day}T06:00:00Z`),
    outcome: "normal",
    code: "normal",
    part: null,
    runId: null,
    reason: "Quality is normal.",
    ...over,
  }) as HarnessDecisionRow;

const live = (over: Partial<HarnessLiveTextRow>): HarnessLiveTextRow =>
  ({
    id: "live-1",
    kind: "playbook",
    how: "shipped",
    version: 2,
    liveAt: new Date("2027-01-04T10:00:00Z"),
    endedAt: null,
    endedHow: null,
    verdict: null,
    sides: null,
    comparedAt: null,
    ...over,
  }) as HarnessLiveTextRow;

const better: RoundEnd = {
  status: "completed",
  better: { before: 0.79, after: 0.9 },
  waits: true,
  isUntested: false,
  message: null,
};

test("the history says what Ratel saw, did and why, the newest first, and leaves normal days out", () => {
  const items = historyOf({
    decisions: [
      decision("2027-01-01", {}),
      decision("2027-01-03", {
        outcome: "started",
        code: "started",
        part: "playbook",
        runId: "run-1",
        reason: "Refund answers fell from 88% to 79%. Ratel trains the playbook.",
      }),
      decision("2027-01-04", { outcome: "waited", code: "result_waits", reason: "Waits." }),
      decision("2027-01-05", {}),
      decision("2027-01-06", {}),
      decision("2027-01-10", {
        outcome: "blocked",
        code: "tool_errors",
        reason: "Tool errors rose.",
      }),
      decision("2027-01-11", {
        outcome: "blocked",
        code: "tool_errors",
        reason: "Tool errors rose.",
      }),
    ],
    rounds: new Map([["run-1", better]]),
    lives: [],
  });
  assert.deepEqual(
    items.map(({ at, text }) => `${at.toISOString().slice(0, 10)} ${text}`),
    [
      "2027-01-10 Tool errors rose.",
      "2027-01-05 Quality is normal again.",
      "2027-01-03 Refund answers fell from 88% to 79%. Ratel trains the playbook. The new version passes 90% of the test, and the live one 79%. It waits for you.",
    ],
  );
});

test("a round that found nothing and one that stopped say so", () => {
  const textOf = (round: RoundEnd) =>
    historyOf({
      decisions: [
        decision("2027-01-03", { code: "started", runId: "run-1", reason: "Quality fell." }),
      ],
      rounds: new Map([["run-1", round]]),
      lives: [],
    })[0]?.text;
  assert.match(textOf({ ...better, better: null, waits: false }) ?? "", /found no better version/);
  assert.match(
    textOf({ ...better, better: null, waits: false, isUntested: true }) ?? "",
    /Ratel could not test it\. Look at it\./,
  );
  assert.match(
    textOf({
      status: "stopped",
      better: null,
      waits: false,
      isUntested: false,
      message: "The model did not answer.",
    }) ?? "",
    /The round stopped. The model did not answer\./,
  );
  assert.match(
    textOf({ status: "open", better: null, waits: false, isUntested: false, message: null }) ?? "",
    /goes on/,
  );
});

test("a version that went live has its effect, and a version taken back has a line of its own", () => {
  const sides = {
    before: { passRate: 0.85 },
    after: { passRate: 0.7 },
  } as HarnessLiveTextRow["sides"];
  const items = historyOf({
    decisions: [],
    rounds: new Map(),
    lives: [
      live({
        verdict: "worse",
        sides,
        comparedAt: new Date(),
        endedAt: new Date("2027-01-09T10:00:00Z"),
        endedHow: "taken_back",
      }),
    ],
  });
  assert.deepEqual(
    items.map(({ tone, text }) => [tone, text]),
    [
      ["neutral", "A person took the new playbook back."],
      [
        "danger",
        "The new playbook went live. Live quality is worse: 85% of the tasks passed before, and 70% after.",
      ],
    ],
  );
});

test("the status of a part puts what a person must act on first", () => {
  const of = (over: Partial<Parameters<typeof statusOf>[0]>) =>
    statusOf({
      part: "prompt",
      isOn: true,
      latest: { code: "normal", part: null, reason: "" },
      isWorse: false,
      waits: false,
      ...over,
    }).text;
  assert.equal(of({}), "Quality is normal. Nothing to do.");
  assert.match(of({ isWorse: true, waits: true }), /worse with the new prompt/);
  assert.match(of({ waits: true }), /waits for you/);
  assert.match(of({ isOn: false }), /does not train the prompt by itself/);
  assert.match(of({ latest: null }), /once a day/);
  assert.match(
    of({ latest: { code: "tool_errors", part: null, reason: "" } }),
    /tool errors rose at the same time\. No training/,
  );
});
