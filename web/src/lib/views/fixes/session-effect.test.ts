import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDuration } from "@/lib/readings/tool-explorer/view";
import { buildFixes } from "./build";
import { fixSavingsText } from "./period";
import { findFix, fixStats } from "./select";
import {
  callsNeeded,
  MEASURE_MAX_CALLS,
  MEASURE_MIN_CALLS,
  MEASURE_MIN_DAYS,
  measureFix,
  parseFixAfter,
  parseFixBaseline,
  parseStoredWaste,
  type StoredWaste,
  sessionFixGain,
  weekly,
} from "./session-effect";
import { type SessionIssueInput, sessionFixFigures } from "./session-issues";
import { fixesInput } from "./test-fixtures";

/**
 * The effect of a session issue's fix: expected from what the issue wastes
 * (never more than was counted, tokens and spend only where measured), and
 * measured once it is marked applied (before, since, and a verdict after a week).
 */

const WASTE: StoredWaste = {
  share: 0.24,
  calls: 57,
  failedCalls: 57,
  ms: 88_000,
  bytes: 0,
  tokens: 11_100,
  tokensMeasured: false,
  usd: null,
};

function issue(over: Partial<SessionIssueInput> = {}): SessionIssueInput {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    kind: "slow_call",
    subjectKey: "export_report",
    toolIds: ["export_report"],
    severity: "medium",
    occurrences: 6,
    calls: 24,
    sessions: 12,
    toolMs: 95_000,
    argsBytes: 0,
    costUsd: null,
    metrics: { maxMs: 48_000 },
    windowDays: 30,
    firstSeenAt: 0,
    lastSeenAt: 0,
    ...over,
  };
}

test("the expected effect is the issue's waste: its calls and waiting, and tokens and spend only where model calls measured them", () => {
  const gain = sessionFixGain(WASTE, 30);
  assert.deepEqual(gain, {
    windowDays: 30,
    roundTrips: 0,
    calls: 57,
    tokens: null,
    usd: null,
    ms: 88_000,
    wasted: { calls: 57, failed: true, bytes: 0 },
  });
  assert.equal(
    fixSavingsText(gain),
    `−57 failed calls · −${formatDuration(88_000)} waiting per month`,
  );
  assert.equal(
    fixSavingsText(gain, "week"),
    `−13 failed calls · −${formatDuration((88_000 * 7) / 30)} waiting per week`,
  );
  // Measured tokens and spend are savings; calls that were extra, not failed, say so.
  const measured = sessionFixGain(
    { ...WASTE, failedCalls: 0, tokensMeasured: true, usd: 0.42 },
    30,
  );
  assert.deepEqual(
    [measured?.tokens, measured?.usd, measured?.wasted],
    [11_100, 0.42, { calls: 57, failed: false, bytes: 0 }],
  );
  assert.match(fixSavingsText(measured)!, /^−57 extra calls · −11k tokens · −\$0\.42 · /);
  // Under a second of waiting is not a saving; an issue that wastes nothing of its own has no effect to show.
  assert.equal(sessionFixGain({ ...WASTE, ms: 400 }, 30)?.ms, null);
  assert.equal(sessionFixGain({ ...WASTE, calls: 0, failedCalls: 0, ms: 0 }, 30), null);
  // Large arguments waste bytes, not calls: what is sent again is the effect.
  const resent = sessionFixGain(
    { ...WASTE, calls: 0, failedCalls: 0, ms: 0, bytes: 36_000_000 },
    90,
  );
  assert.deepEqual(resent?.wasted, { calls: 0, failed: false, bytes: 36_000_000 });
  assert.equal(fixSavingsText(resent), "−12 MB sent again per month");
  assert.equal(sessionFixGain(null, 30), null);
  assert.equal(sessionFixGain(WASTE, 0), null);
  // A gain of any other fix reads as before.
  assert.equal(
    fixSavingsText({ windowDays: 30, roundTrips: 4, calls: 9, tokens: null, usd: null, ms: null }),
    null,
  );
});

test("a stored waste, baseline and reading are read back strictly", () => {
  assert.deepEqual(parseStoredWaste({ ...WASTE, extra: "x" }), WASTE);
  assert.equal(parseStoredWaste({ ...WASTE, calls: "57" }), null);
  assert.equal(parseStoredWaste(null), null);
  assert.deepEqual(parseFixBaseline({ times: 57, calls: 57, sessions: 12, windowDays: 30 }), {
    times: 57,
    calls: 57,
    sessions: 12,
    windowDays: 30,
  });
  assert.equal(parseFixBaseline({ times: 57, calls: 57, sessions: 12, windowDays: 0 }), null);
  assert.deepEqual(
    parseFixAfter({ times: 3, calls: 3, sessions: 2, days: 9, readAt: "2026-11-20T00:00:00.000Z" }),
    { times: 3, calls: 3, sessions: 2, days: 9, readAt: "2026-11-20T00:00:00.000Z" },
  );
  assert.equal(parseFixAfter({ times: 3, calls: 3, sessions: 2, days: 9 }), null);
});

/**
 * Errors the tool hides, a cause that holds: an issue whose fix is known without the
 * customer's code (`cause-fixes.ts`), so it is listed.
 */
function hidden(over: Partial<SessionIssueInput> = {}): SessionIssueInput {
  return issue({
    kind: "hidden_error",
    severity: "high",
    occurrences: 40,
    calls: 40,
    sessions: 30,
    metrics: {
      tier: "supported",
      hiddenRate: 0.2,
      hiddenCalls: 50,
      retried: 2,
      markedFailures: 30,
      markedRetried: 21,
      projectMarkedFailures: 80,
      projectMarkedRetried: 40,
    },
    ...over,
  });
}

test("a session issue's fix shows what its issue wastes as its effect, with the target it assumes, and keeps its place in the list", () => {
  const plain = buildFixes(fixesInput({ sessionIssues: [hidden()] }));
  const withWaste = buildFixes(fixesInput({ sessionIssues: [hidden({ waste: WASTE })] }));
  const before = findFix(plain.open, "session:11111111-1111-4111-8111-111111111111")!;
  const fix = findFix(withWaste.open, "session:11111111-1111-4111-8111-111111111111")!;
  // No waste stored (an older row): not measured, as before.
  assert.deepEqual([before.effect, before.gain], [null, null]);
  assert.equal(
    fix.effect?.value,
    `−57 failed calls · −${formatDuration(88_000)} waiting per month`,
  );
  assert.equal(
    fix.effect?.detail,
    "if share of export_report's calls that hide an error in a successful result: from 20% to 0%",
  );
  assert.equal(fix.gain?.windowDays, 30);
  // It ranks by its issue, where it ranked without the effect.
  assert.deepEqual(fix.rank, before.rank);
  assert.deepEqual(
    withWaste.open.map((one) => one.id),
    plain.open.map((one) => one.id),
  );
  // Its share of the waste joins its numbers.
  assert.deepEqual(sessionFixFigures(issue({ waste: WASTE })).at(-1), {
    label: "Share of waste",
    value: "24%",
  });
  assert.equal(
    sessionFixFigures(issue()).some((figure) => figure.label === "Share of waste"),
    false,
  );
  // The waiting it saves counts in the page's totals; the other sources' fixes are the same fixes.
  assert.ok(
    (fixStats(withWaste.open).savings.total.absolute.ms ?? 0) >
      (fixStats(plain.open).savings.total.absolute.ms ?? 0),
  );
  assert.deepEqual(
    withWaste.open.filter((one) => one.source !== "session"),
    plain.open.filter((one) => one.source !== "session"),
  );
});

test("two issues behind one fix add up what they waste", () => {
  const error = hidden({
    id: "22222222-2222-4222-8222-222222222222",
    subjectKey: "save_note|a",
    toolIds: ["save_note"],
    waste: WASTE,
  });
  const ended = hidden({
    id: "33333333-3333-4333-8333-333333333333",
    subjectKey: "save_note|b",
    toolIds: ["save_note"],
    waste: { ...WASTE, share: 0.06, calls: 5, failedCalls: 5, ms: 2_000 },
  });
  const model = buildFixes(fixesInput({ sessionIssues: [error, ended] }));
  const fix = findFix(model.open, `session:${error.id}`)!;
  assert.equal(findFix(model.open, `session:${ended.id}`)?.id, fix.id);
  assert.deepEqual(
    [fix.gain?.calls, fix.gain?.ms, fix.gain?.wasted],
    [62, 90_000, { calls: 62, failed: true, bytes: 0 }],
  );
});

test("an applied fix is measured: before, since, and a verdict once a week of sessions is read", () => {
  const baseline = { times: 57, calls: 57, sessions: 12, windowDays: 30 };
  const after = (times: number, days: number) => ({
    times,
    calls: times,
    sessions: Math.min(times, 3),
    days,
    readAt: "2026-11-20T00:00:00.000Z",
  });
  const working = measureFix(baseline, after(3, 9));
  assert.deepEqual([working.verdict, working.label], ["working", "Working"]);
  assert.equal(
    working.sentence,
    "Before: 57 times in 30 days (13 a week). Since applied, 9 days: 3 times (2.3 a week).",
  );
  assert.deepEqual(
    [measureFix(baseline, after(9, 9)).verdict, measureFix(baseline, after(20, 9)).verdict],
    ["better", "same"],
  );
  assert.equal(measureFix(baseline, after(0, 14)).verdict, "working");
  // Fewer than a week of sessions, or no reading yet: no verdict, and it says what it waits for.
  const early = measureFix(baseline, after(0, 2));
  assert.deepEqual([early.verdict, early.label], ["early", "Too early to say"]);
  assert.match(
    early.sentence,
    new RegExp(`A verdict needs ${MEASURE_MIN_DAYS} days of sessions\\.$`),
  );
  const unread = measureFix(baseline, null);
  assert.deepEqual([unread.verdict, unread.since], ["early", null]);
  assert.match(unread.sentence, /No reading since it was applied yet\.$/);
  assert.equal(measureFix(null, after(3, 9)).verdict, "early");
  assert.deepEqual(
    [weekly(0), weekly(0.4), weekly(2.34), weekly(13.3)],
    ["0", "under 1", "2.3", "13"],
  );
});

test("applied session fixes are listed apart, with their measurement and a way back; the open list and its totals do not count them", () => {
  const applied = issue({ waste: WASTE });
  const measured = measureFix(
    { times: 6, calls: 24, sessions: 12, windowDays: 30 },
    { times: 0, calls: 0, sessions: 0, days: 10, readAt: "2026-11-20T00:00:00.000Z" },
  );
  const model = buildFixes(
    fixesInput({
      sessionIssues: [],
      sessionApplied: [{ issue: applied, appliedAt: "2026-11-10T00:00:00.000Z", measured }],
    }),
  );
  const plain = buildFixes(fixesInput({ sessionIssues: [] }));
  assert.equal(model.measured?.length, 1);
  const fix = model.measured![0]!;
  assert.deepEqual(
    [fix.id, fix.status, fix.appliedAt, fix.source],
    [`session:${applied.id}`, "applied", "2026-11-10T00:00:00.000Z", "session"],
  );
  assert.ok(fix.detail.source === "session");
  assert.deepEqual(fix.detail.measured, measured);
  // Reopen is its one decision; nothing is left to save.
  assert.deepEqual(
    [fix.actions.reopen, fix.actions.markApplied, fix.actions.dismiss, fix.effect, fix.gain],
    [true, undefined, false, null, null],
  );
  // The open list, the rewrites' applied list and the totals are what they were.
  assert.deepEqual(
    [model.open, model.applied, model.stats],
    [plain.open, plain.applied, plain.stats],
  );
  // Not read: the model has no such list at all.
  assert.equal("measured" in buildFixes(fixesInput()), false);
});

test("a fix with a kept target is read on that number: reached, better, no change (undo it after two weeks), or worse", () => {
  const target = {
    measure: "Share of plan_gate's calls failing in codex",
    now: 0.29,
    goal: 0,
    unit: "share" as const,
    spec: { read: "segment_failure_share" as const, toolId: "plan_gate", segment: "codex" },
  };
  const baseline = { times: 19, calls: 19, sessions: 8, windowDays: 7, target };
  const after = (value: number, days: number, base = 60) => ({
    times: 0,
    calls: 0,
    sessions: 0,
    days,
    readAt: "2026-11-30T00:00:00.000Z",
    target: { value, base },
  });
  const read = (value: number, days = 9, base = 60) =>
    measureFix(baseline, after(value, days, base));
  assert.deepEqual([read(0.01).verdict, read(0.01).label], ["working", "Reached its target"]);
  assert.deepEqual(
    [read(0.15).verdict, read(0.15).label],
    ["better", "Better, not at its target yet"],
  );
  assert.deepEqual([read(0.28).verdict, read(0.28).undo], ["same", undefined]);
  // No change after two weeks: the change is one to undo.
  assert.deepEqual([read(0.28, 15).verdict, read(0.28, 15).undo], ["same", true]);
  assert.match(read(0.28, 15).sentence, /No change after 15 days: undo the change/);
  assert.deepEqual(
    [read(0.45).verdict, read(0.45).label, read(0.45).undo],
    ["worse", "Worse than before", true],
  );
  // Too early: under a week, or too few calls it applies to, or none yet. Times found again are not what is read.
  assert.equal(read(0, 3).verdict, "early");
  assert.equal(read(0, 9, 4).verdict, "early");
  assert.equal(
    measureFix(baseline, { times: 0, calls: 0, sessions: 0, days: 9, readAt: "x", target: null })
      .verdict,
    "early",
  );
  assert.deepEqual(read(0.15).target, {
    measure: target.measure,
    before: "29%",
    since: "15%",
    goal: "0%",
  });
  // The kept target survives being stored and read back; a target with no way to read it again is dropped.
  assert.deepEqual(parseFixBaseline(JSON.parse(JSON.stringify(baseline)))?.target, target);
  assert.equal(
    parseFixBaseline({ ...baseline, target: { ...target, spec: { read: "nonsense" } } })?.target,
    undefined,
  );
  assert.deepEqual(parseFixAfter(JSON.parse(JSON.stringify(after(0.1, 9))))?.target, {
    value: 0.1,
    base: 60,
  });
  // Without a target a fix is read as before, on how often it happens; far more often than before is worse.
  assert.equal(
    measureFix(
      { times: 10, calls: 10, sessions: 5, windowDays: 30 },
      { times: 20, calls: 20, sessions: 9, days: 9, readAt: "x" },
    ).verdict,
    "worse",
  );
});

test("a share waits for the calls that would have shown it: never fewer than ten", () => {
  // (1 - p0)^n <= 0.05: a common issue needs few calls, a rare one many, never under 10, at most 1,000.
  assert.equal(callsNeeded(0.5), MEASURE_MIN_CALLS);
  assert.equal(callsNeeded(0.29), MEASURE_MIN_CALLS);
  assert.equal(callsNeeded(0.1), 29);
  assert.equal(callsNeeded(0.02), 149);
  assert.equal(callsNeeded(0.0001), MEASURE_MAX_CALLS);
  for (const p of [0, 1, -1, Number.NaN]) assert.equal(callsNeeded(p), MEASURE_MIN_CALLS);
  for (let p = 0.001; p < 1; p += 0.01) {
    const n = callsNeeded(p);
    assert.ok(n >= MEASURE_MIN_CALLS && n <= MEASURE_MAX_CALLS);
    if (n > MEASURE_MIN_CALLS && n < MEASURE_MAX_CALLS)
      assert.ok((1 - p) ** n <= 0.05 && (1 - p) ** (n - 1) > 0.05);
  }

  const target = {
    measure: "Share of save_item's calls failing",
    now: 0.02,
    goal: 0,
    unit: "share" as const,
    spec: { read: "tool_failure_share" as const, toolId: "save_item" },
  };
  const baseline = { times: 19, calls: 950, sessions: 40, windowDays: 7, target };
  const after = (base: number) => ({
    times: 0,
    calls: 0,
    sessions: 0,
    days: 9,
    readAt: "2026-11-30T00:00:00.000Z",
    target: { value: 0, base },
  });
  // 60 calls could miss an issue in 2% of them; 149 are needed.
  const early = measureFix(baseline as never, after(60));
  assert.equal(early.verdict, "early");
  assert.deepEqual(early.calls, { needed: 149, since: 60 });
  assert.match(early.sentence, /A verdict needs 7 days and 149 calls, 60 so far: fewer could miss/);
  const read = measureFix(baseline as never, after(150));
  assert.equal(read.verdict, "working");
  assert.deepEqual(read.calls, { needed: 149, since: 150 });
  // A target that is not a share is read as before.
  const ms = measureFix(
    { ...baseline, target: { ...target, unit: "ms" as const, now: 9_000, goal: 2_000 } } as never,
    { ...after(60), target: { value: 1_500, base: 60 } },
  );
  assert.equal(ms.verdict, "working");
  assert.equal(ms.calls, undefined);
});
