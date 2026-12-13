import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { analyzeProblems } from "./analyze";
import { testSession } from "./testing";
import { resolveProblemThresholds } from "./thresholds";
import { vitalFew } from "./waste";

/** Every issue a cause, however few its sessions: these test how waste is counted. */
const T = { ...resolveProblemThresholds({}), minIssueSessions: 1 };
const read = (rows: Parameters<typeof analyzeProblems>[0]) =>
  analyzeProblems(rows, { thresholds: T }).waste;

test("each call is wasted once: a failed call under its error, a repeat after the first, a search after the first", () => {
  const rows = [
    ...testSession("a")
      .call("save", { error: "validation_failed", ms: 40 })
      .call("save", { error: "validation_failed", ms: 40 })
      .call("save", { error: "validation_failed", ms: 40 }).rows,
    ...testSession("b")
      .calls(5, "list", { ms: 100, gapMs: 500 })
      .search()
      .search()
      .search()
      .call("read").rows,
  ];
  const waste = read(rows);
  const byKind = new Map(waste.causes.map((cause) => [cause.kind, cause]));
  // The three failures count once, under the error, not again under the retry run.
  assert.equal(byKind.get("error_group")?.failedCalls, 3);
  assert.equal(byKind.get("error_group")?.wastedCalls, 3);
  assert.equal(byKind.has("retry_while_failing"), false);
  assert.equal(byKind.get("repeated_call")?.wastedCalls, 4, "the first call was needed");
  assert.equal(byKind.get("repeated_call")?.wastedMs, 400);
  assert.equal(byKind.get("search_run")?.wastedCalls, 2);
  assert.equal(waste.wasted.calls, 9);
  assert.equal(waste.totals.calls, 9);
  assert.equal(waste.totals.failedCalls, 3);
});

test("a slow call wastes only its time over the tool's usual time, and large arguments only what is sent again", () => {
  const slow = testSession("s");
  for (let i = 0; i < 25; i += 1) slow.call("report", { ms: 1_000, gapMs: 120_000 });
  slow.call("report", { ms: 41_000, gapMs: 120_000 });
  const big = testSession("b")
    .call("save_doc", { bytes: 200_000, gapMs: 120_000 })
    .call("save_doc", { bytes: 200_000, gapMs: 120_000 })
    .call("save_doc", { bytes: 200_000, gapMs: 120_000 });
  const waste = read([...slow.rows, ...big.rows]);
  const byKind = new Map(waste.causes.map((cause) => [cause.kind, cause]));
  assert.equal(byKind.get("slow_call")?.wastedMs, 40_000);
  assert.equal(byKind.get("slow_call")?.wastedCalls, 0);
  assert.equal(byKind.get("large_arguments")?.wastedBytes, 400_000);
});

test("shares add up to the whole, largest first, and the few are the fewest that reach the target", () => {
  const analysis = analyzeProblems(
    problemsDemoRows(buildProblemsDemo({ anchorMs: Date.UTC(2026, 10, 9, 12) }).events),
    { thresholds: T, windowMs: PROBLEMS_DEMO_DAYS * 86_400_000 },
  );
  const { waste } = analysis;
  assert.ok(waste.causes.length > 3);
  assert.ok(Math.abs(waste.causes.reduce((total, cause) => total + cause.share, 0) - 1) < 1e-9);
  for (let i = 1; i < waste.causes.length; i += 1)
    assert.ok(waste.causes[i - 1]!.share >= waste.causes[i]!.share);
  const ids = new Set(analysis.problems.map((problem) => problem.id));
  for (const cause of waste.causes)
    assert.ok(ids.has(cause.problemId), `${cause.problemId} opens a listed issue`);

  const few = vitalFew(waste, 0.8, 8);
  assert.ok(few.share >= 0.8 || few.causes.length === 8);
  const shorter = few.causes.slice(0, -1).reduce((total, cause) => total + cause.share, 0);
  assert.ok(shorter < 0.8, "one fewer would not reach the target");
  assert.equal(vitalFew(waste, 0.8, 2).causes.length, 2, "never more than the cap");
});

test("nothing wasted is no Pareto", () => {
  const waste = read(testSession("clean").call("read").call("write").rows);
  assert.deepEqual(waste.causes, []);
  assert.deepEqual(vitalFew(waste).causes, []);
});

test("model spend follows the wasted calls: the round trip after a wasted call, the one before a re-send, never waiting", () => {
  const s = testSession("m");
  // Four calls of one tool, each followed by the round trip that reads its result.
  for (let i = 0; i < 4; i += 1) s.call("list", { ms: 100, gapMs: 500 }).model(10_000, 100);
  const priced = read(s.rows);
  const repeat = priced.causes.find((cause) => cause.kind === "repeated_call")!;
  const perTrip = priced.totals.costUsd! / 4;
  assert.ok(perTrip > 0);
  assert.ok(Math.abs(repeat.costUsd! - 3 * perTrip) < 1e-6, "the three calls after the first");
  assert.ok(Math.abs(priced.wasted.costUsd! - 3 * perTrip) < 1e-6);

  const big = testSession("b");
  for (let i = 0; i < 3; i += 1)
    big.model(2_000, 50_000).call("save_doc", { bytes: 200_000, gapMs: 120_000 });
  const bytes = read(big.rows).causes.find((cause) => cause.kind === "large_arguments")!;
  assert.ok(bytes.costUsd! > 0, "the round trips that wrote the re-sent arguments");
  assert.ok(Math.abs(bytes.costUsd! - (2 / 3) * read(big.rows).totals.costUsd!) < 1e-6);

  const unpriced = read(testSession("u").calls(4, "list", { gapMs: 500 }).rows);
  assert.equal(unpriced.totals.costUsd, null);
  assert.equal(unpriced.wasted.costUsd, null);
  assert.ok(
    unpriced.causes.every((cause) => cause.costUsd === null),
    "never estimated",
  );
});

test("tokens are measured from model calls when they are sent, and estimated from arguments when not", () => {
  const measured = testSession("m");
  for (let i = 0; i < 4; i += 1)
    measured.call("list", { ms: 100, gapMs: 500, bytes: 400 }).model(10_000, 100);
  const withModels = read(measured.rows);
  assert.equal(withModels.tokensMeasured, true);
  const repeat = withModels.causes.find((cause) => cause.kind === "repeated_call")!;
  assert.deepEqual(
    repeat.tokens,
    { input: 30_000, output: 300, cached: 0 },
    "the three round trips after the first call",
  );
  assert.deepEqual(withModels.totals.tokens, { input: 40_000, output: 400, cached: 0 });

  const bare = testSession("e").calls(4, "list", { ms: 100, gapMs: 500, bytes: 400 });
  bare
    .call("save_doc", { bytes: 200_000, gapMs: 120_000 })
    .call("save_doc", { bytes: 200_000, gapMs: 120_000 });
  const estimated = read(bare.rows);
  assert.equal(estimated.tokensMeasured, false);
  assert.deepEqual(
    estimated.causes.find((cause) => cause.kind === "repeated_call")!.tokens,
    { input: 0, output: 300, cached: 0 },
    "3 calls x 400 bytes / 4",
  );
  assert.deepEqual(
    estimated.causes.find((cause) => cause.kind === "large_arguments")!.tokens,
    { input: 0, output: 50_000, cached: 0 },
    "the re-send's 200 KB / 4",
  );
  assert.equal(estimated.totals.tokens.output, Math.round((4 * 400 + 2 * 200_000) / 4));
  assert.ok(
    estimated.causes.every((cause) => cause.costUsd === null),
    "spend is never estimated here",
  );
});
