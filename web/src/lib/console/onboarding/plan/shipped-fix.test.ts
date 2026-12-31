import assert from "node:assert/strict";
import { test } from "node:test";
import { type FixAfter, type FixBaseline, measureFix } from "@/lib/views/fixes/session-effect";
import { shippedFixResult } from "./shipped-fix";

const BEFORE: FixBaseline = { times: 60, calls: 60, sessions: 12, windowDays: 30 };
const after = (over: Partial<FixAfter> = {}): FixAfter => ({
  times: 0,
  calls: 0,
  sessions: 0,
  days: 14,
  readAt: "2026-12-20T00:00:00.000Z",
  ...over,
});
const read = (...given: Parameters<typeof measureFix>) => {
  const measured = measureFix(...given);
  const { measured: sentence, result } = shippedFixResult(measured);
  assert.equal(sentence, measured.sentence, "the sentence stays the one of the Fixes page");
  return result;
};

test("a fix that works, and one that is too early to say, give their weekly rates", () => {
  assert.deepEqual(read(BEFORE, after()), {
    verdict: "working",
    before: "14",
    since: "0",
    unit: "times a week",
  });
  assert.deepEqual(read(BEFORE, null), {
    verdict: "early",
    before: "14",
    since: null,
    unit: "times a week",
  });
});

test("a fix with a target gives the figures of its target", () => {
  const target: FixBaseline["target"] = {
    measure: "Failed calls",
    now: 0.4,
    goal: 0.05,
    unit: "share",
    spec: { read: "failure" } as never,
  };
  assert.deepEqual(
    read({ ...BEFORE, target }, after({ target: { value: 0.04, base: 500 } as never })),
    { verdict: "working", before: "40%", since: "4%", unit: "Failed calls" },
  );
});

test("a fix with no reading has no result", () => {
  assert.deepEqual(shippedFixResult(null), { measured: null, result: null });
});
