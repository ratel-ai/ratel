import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActivePrompt, FailedRun } from "./active";
import { failurePattern, groupFailures } from "./group";

test("a failure pattern drops the parts that change from run to run", () => {
  assert.equal(
    failurePattern(
      'Refund 4f1c2a9e-1111-4111-8111-111111111111 failed: order "A-1234" was refunded twice at 12:01',
    ),
    "refund <id> failed: order <text> was refunded twice at <n>:<n>",
  );
  assert.equal(failurePattern("   "), "the run failed");
  assert.ok(failurePattern("x".repeat(500)).length <= 160);
});

const V2: ActivePrompt = {
  kind: "catalog",
  promptId: "p1",
  name: "support-agent",
  version: 2,
  text: "v2",
  source: "live_at_time",
};
const V3: ActivePrompt = { ...V2, version: 3, text: "v3", source: "sdk" };

function runs(n: number, error: string, prefix: string): FailedRun[] {
  return Array.from({ length: n }, (_, i) => ({
    traceId: `${prefix}${i}`,
    at: new Date(Date.UTC(2026, 11, 3, i)),
    agentKey: "support-agent",
    prompts: [],
    matched: [],
    error,
  }));
}

test("failures group by the exact prompt version and pattern, biggest first, with a floor", () => {
  const all = [
    ...runs(4, "Refund 12 failed twice", "a"),
    ...runs(3, "Refund 99 failed twice", "b"),
    ...runs(2, "Timeout", "c"),
  ];
  const resolve = (run: FailedRun) => [run.traceId.startsWith("b") ? V3 : V2];
  const groups = groupFailures(all, resolve, { minRuns: 3 });
  assert.deepEqual(
    groups.map((group) => [
      group.prompt.version,
      group.pattern,
      group.traceIds.length,
      group.source,
    ]),
    [
      [2, "refund <n> failed twice", 4, "live_at_time"],
      [3, "refund <n> failed twice", 3, "sdk"],
    ],
  );
  // Runs without an active prompt are left out.
  assert.deepEqual(
    groupFailures(all, () => [], { minRuns: 1 }),
    [],
  );
});

test("a group keeps at most the sample cap of trace ids and errors, and counts every run", () => {
  const groups = groupFailures(runs(30, "Boom 1", "z"), () => [V2], { minRuns: 3, sample: 5 });
  assert.equal(groups[0]?.count, 30);
  assert.equal(groups[0]?.traceIds.length, 5);
  assert.equal(groups[0]?.errors.length, 1);
});

test("a group claims the weakest source of its runs: one text match among SDK runs is a text match", () => {
  const all = runs(4, "Boom", "a");
  const resolve = (run: FailedRun): ActivePrompt[] =>
    run.traceId === "a2" ? [{ ...V3, source: "text_match" }] : [V3];
  const [group] = groupFailures(all, resolve, { minRuns: 3 });
  assert.equal(group?.source, "text_match");
  assert.equal(group?.prompt.source, "text_match");
});

test("a run that read two prompts counts in the group of each", () => {
  const other: ActivePrompt = { ...V2, promptId: "p2", name: "triage" };
  const groups = groupFailures(runs(3, "Boom", "m"), () => [V2, other], { minRuns: 3 });
  assert.deepEqual(groups.map((group) => [group.prompt.name, group.count]).sort(), [
    ["support-agent", 3],
    ["triage", 3],
  ]);
});
