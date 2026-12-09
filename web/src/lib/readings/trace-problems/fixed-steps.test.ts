import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { type BenchCallOptions, type BenchSession, benchSession } from "./bench/builder";
import { chainedShare, detectFixedSteps, fixedCallShare } from "./fixed-steps";
import { measureTarget, parseTargetSpec } from "./target";
import { TEST_T0 } from "./testing";
import { buildTimelines } from "./timeline";
import type { ProblemEventRow } from "./types";

/**
 * Model steps that decide nothing: a run that makes one fixed call, and two
 * calls that always follow each other through one model call. Both are read
 * from the run's own steps, and both say a cause only where the traces rule
 * out what the model could still decide.
 */

const DAY = 86_400_000;
const WINDOW = { windowMs: 14 * DAY, requireEvidence: true };

/** `n` runs over ten days, one a session, each written by `write`. */
function runs(
  tag: string,
  n: number,
  write: (s: BenchSession, k: number) => void,
  segment: string | null = null,
  withRun = true,
): ProblemEventRow[] {
  return Array.from({ length: n }, (_, k) => {
    const s = benchSession(`${tag}-${k}`, TEST_T0 + Math.floor((k / n) * 10 * DAY), segment);
    if (withRun) s.run(`${tag}-run-${k}`);
    write(s, k);
    return s.rows;
  }).flat();
}

/** A run that makes one call, with a model call before it and one after. */
const oneCall =
  (toolId: string, options: BenchCallOptions = {}) =>
  (s: BenchSession) => {
    s.model().call(toolId, options).model();
  };
/** A run of ordinary work: a list, then a read or a write, a model call a step. */
const work = (s: BenchSession, k: number) => {
  s.model().call("list");
  s.model().call(k % 2 ? "read" : "write");
  s.model();
};
const SAME = { hash: "the-same-arguments" };

const fixedFacts = (rows: ProblemEventRow[], toolId = "lookup", untimed?: ReadonlySet<string>) =>
  detectFixedSteps(buildTimelines(rows), untimed).facts.get(`fixed_call:${toolId}`);
const chainFacts = (rows: ProblemEventRow[]) =>
  detectFixedSteps(buildTimelines(rows)).facts.get("chained_calls:prep>write");
const tierOf = (rows: ProblemEventRow[], id: string) =>
  analyzeProblems(rows, WINDOW).problems.find((problem) => problem.id === id)?.tier;

test("a model used for one fixed call: listed with its runs and what the model call before it costs", () => {
  const rows = [...runs("one", 60, oneCall("lookup", SAME)), ...runs("work", 140, work)];
  const facts = fixedFacts(rows)!;
  assert.deepEqual(
    {
      runs: facts.runs,
      fixedRuns: facts.fixedRuns,
      fixedRunShare: facts.fixedRunShare,
      oneCallRuns: facts.oneCallRuns,
      oneCallShare: facts.oneCallShare,
      toolRuns: facts.toolRuns,
      stepTokens: facts.stepTokens,
      stepTokensTotal: facts.stepTokensTotal,
    },
    {
      runs: 200,
      fixedRuns: 60,
      fixedRunShare: 0.3,
      oneCallRuns: 60,
      oneCallShare: 1,
      toolRuns: 60,
      stepTokens: 2_300,
      stepTokensTotal: 60 * 2_300,
    },
  );
  // One occurrence a run: its call, and the model call before it as what it costs.
  const found = detectFixedSteps(buildTimelines(rows)).instances;
  assert.equal(found.length, 60);
  assert.ok(found.every((one) => one.kind === "fixed_call" && one.tokens === 2_300));
  const problem = analyzeProblems(rows, WINDOW).problems.find((one) => one.kind === "fixed_call")!;
  assert.deepEqual([problem.id, problem.occurrences], ["fixed_call:lookup", 60]);
});

test("the cause is said only where the model chooses neither the runs nor the arguments", () => {
  const others = runs("work", 140, work, "main");
  // One agent's whole work, the same arguments every time: its model call decides nothing.
  const scoped = [
    ...runs("one", 60, oneCall("lookup", SAME), "router"),
    ...runs("rare", 3, work, "router"),
    ...others,
  ];
  const facts = fixedFacts(scoped)!;
  assert.deepEqual(
    [
      facts.scopeSegment,
      facts.scopeRuns,
      facts.scopeFixedRuns,
      facts.hashedRuns,
      facts.sameArgsRuns,
      facts.sameArgs,
      facts.fixedDecision,
    ],
    ["router", 63, 60, 60, 60, true, true],
  );
  assert.equal(tierOf(scoped, "fixed_call:lookup"), "supported");

  // The same arguments, among one agent's other work: the model still chooses which runs make the call.
  const chosen = [...runs("one", 60, oneCall("lookup", SAME), "main"), ...others];
  assert.deepEqual(
    [
      fixedFacts(chosen)!.sameArgs,
      fixedFacts(chosen)!.fixedDecision,
      fixedFacts(chosen)!.scopeRuns,
    ],
    [true, false, 200],
  );
  assert.equal(fixedFacts(chosen)!.scopeSegment, undefined);
  assert.equal(tierOf(chosen, "fixed_call:lookup"), "hypothesis");

  // One agent's whole work, new arguments every time: the model may write them.
  const varied = [...runs("one", 60, oneCall("lookup"), "router"), ...others];
  assert.deepEqual(
    [fixedFacts(varied)!.sameArgs, fixedFacts(varied)!.fixedDecision],
    [false, false],
  );
  assert.equal(tierOf(varied, "fixed_call:lookup"), "hypothesis");

  // Runs that answer with no tool call name no agent: they count against the one that makes the call.
  const silent = runs("silent", 20, (s) => {
    s.model().model();
  });
  assert.deepEqual(
    [fixedFacts([...scoped, ...silent])!.fixedDecision, fixedFacts([...scoped, ...silent])!.runs],
    [false, 223],
  );

  // The whole project: nearly every run is such a run.
  const whole = [...runs("one", 60, oneCall("lookup", SAME)), ...runs("rare", 4, work)];
  assert.deepEqual(
    [
      fixedFacts(whole)!.fixedDecision,
      fixedFacts(whole)!.scopeRuns,
      fixedFacts(whole)!.scopeSegment,
    ],
    [true, 64, undefined],
  );
});

test("no fixed call: too few runs, a model that chooses among tools, a general tool, runs that cannot be read", () => {
  const others = runs("work", 140, work);
  assert.equal(fixedFacts([...runs("one", 40, oneCall("lookup", SAME)), ...others]), undefined);
  // Enough runs, but under a tenth of all of them.
  assert.equal(
    fixedFacts([...runs("one", 60, oneCall("lookup", SAME)), ...runs("work", 640, work)]),
    undefined,
  );
  // One-call runs of two tools: the model chooses.
  const two = [
    ...runs("one", 60, oneCall("lookup", SAME)),
    ...runs("else", 40, oneCall("search", SAME)),
    ...others,
  ];
  assert.deepEqual([...detectFixedSteps(buildTimelines(two)).facts.keys()], []);
  // A tool most other runs call too: sometimes it is enough alone.
  assert.equal(
    fixedFacts([...runs("one", 60, oneCall("read", SAME)), ...others], "read"),
    undefined,
  );
  // Without a run id, or with one model call a run, the steps of a run are not known.
  assert.equal(
    fixedFacts([...runs("one", 60, oneCall("lookup", SAME), null, false), ...others]),
    undefined,
  );
  const single = runs("one", 200, (s) => {
    s.model().call("lookup", SAME);
  });
  assert.equal(fixedFacts(single), undefined);
  // A call that failed is not the run's work done.
  assert.equal(
    fixedFacts([...runs("one", 60, oneCall("lookup", { ...SAME, error: "boom" })), ...others]),
    undefined,
  );
});

test("a tool that hands its work to a sub-agent, or waits for a person, is no fixed call", () => {
  const others = runs("work", 140, work);
  const delegated = [
    ...runs("one", 60, oneCall("lookup", { ...SAME, ms: 6_000, inside: 2 })),
    ...others,
  ];
  assert.equal(fixedFacts(delegated), undefined);
  const plain = [...runs("one", 60, oneCall("lookup", SAME)), ...others];
  assert.ok(fixedFacts(plain));
  assert.equal(fixedFacts(plain, "lookup", new Set(["lookup"])), undefined);
});

test("two calls with a fixed step between: listed with the calls and what the model call between them costs", () => {
  const chain = (s: BenchSession) => {
    s.model().call("prep");
    s.model().call("write");
    s.model();
  };
  const rows = [...runs("chain", 40, chain), ...runs("work", 40, work)];
  const facts = chainFacts(rows)!;
  assert.deepEqual(
    {
      firstCalls: facts.firstCalls,
      chainedCalls: facts.chainedCalls,
      chainedShare: facts.chainedShare,
      firstHalfShare: facts.firstHalfShare,
      secondHalfShare: facts.secondHalfShare,
      runs: facts.runs,
      chainedRuns: facts.chainedRuns,
      chainedRunShare: facts.chainedRunShare,
      stepTokens: facts.stepTokens,
      stepTokensTotal: facts.stepTokensTotal,
      secondHashed: facts.secondHashed,
      secondFixedArgs: facts.secondFixedArgs,
    },
    {
      firstCalls: 40,
      chainedCalls: 40,
      chainedShare: 1,
      firstHalfShare: 1,
      secondHalfShare: 1,
      runs: 80,
      chainedRuns: 40,
      chainedRunShare: 0.5,
      stepTokens: 2_300,
      stepTokensTotal: 40 * 2_300,
      secondHashed: 40,
      secondFixedArgs: false,
    },
  );
  const found = detectFixedSteps(buildTimelines(rows)).instances;
  assert.equal(found.length, 40);
  assert.ok(found.every((one) => one.kind === "chained_calls" && one.eventIds?.length === 2));
  const problem = analyzeProblems(rows, WINDOW).problems.find(
    (one) => one.kind === "chained_calls",
  )!;
  assert.deepEqual(
    [problem.id, problem.toolIds, problem.tier],
    ["chained_calls:prep>write", ["prep", "write"], "supported"],
  );
  // No other pair of the window is fixed: after a list comes a read or a write.
  assert.deepEqual(
    [...detectFixedSteps(buildTimelines(rows)).facts.keys()],
    ["chained_calls:prep>write"],
  );

  // The second call's arguments the same every time: it needs nothing the model step writes.
  const fixedArgs = runs("chain", 40, (s) => {
    s.model().call("prep");
    s.model().call("write", SAME);
    s.model();
  });
  assert.deepEqual(
    [chainFacts(fixedArgs)!.secondFixedArgs, chainFacts(fixedArgs)!.secondSameArgs],
    [true, 40],
  );
});

test("no chain: another call sometimes comes first, two model calls or none between, calls side by side, one half of the window only", () => {
  const write = (shape: (k: number) => "chain" | "other" | "two" | "none" | "beside") =>
    runs("chain", 40, (s, k) => {
      s.model().call("prep");
      const kind = shape(k);
      if (kind === "other") s.model().call("read");
      if (kind === "two") s.model();
      if (kind === "none") s.call("write");
      else if (kind === "beside") s.model().call("write", { gapMs: -400 });
      else s.model().call("write");
      s.model();
    });
  assert.ok(chainFacts(write(() => "chain")));
  // One call in ten goes elsewhere first.
  assert.equal(chainFacts(write((k) => (k % 10 === 0 ? "other" : "chain"))), undefined);
  assert.equal(chainFacts(write(() => "two")), undefined);
  assert.equal(chainFacts(write(() => "none")), undefined);
  assert.equal(chainFacts(write(() => "beside")), undefined);
  // 38 of 40 overall, but 18 of 20 in the second half: a habit must hold in both.
  assert.equal(chainFacts(write((k) => (k === 30 || k === 35 ? "other" : "chain"))), undefined);
  assert.ok(chainFacts(write((k) => (k === 5 || k === 35 ? "other" : "chain"))));
  // Too few calls, and a first call that failed.
  const few = runs("few", 15, (s) => {
    s.model().call("prep");
    s.model().call("write");
    s.model();
  });
  assert.equal(chainFacts(few), undefined);
  const failed = runs("failed", 40, (s) => {
    s.model().call("prep", { error: "boom" });
    s.model().call("write");
    s.model();
  });
  assert.equal(chainFacts(failed), undefined);
});

test("the numbers a fix moves are read again from the timelines alone", () => {
  const rows = [
    ...runs("one", 60, oneCall("lookup", SAME)),
    ...runs("chain", 40, (s) => {
      s.model().call("prep");
      s.model().call("write");
      s.model();
    }),
    ...runs("work", 100, work),
  ];
  const timelines = buildTimelines(rows);
  assert.deepEqual(fixedCallShare(timelines, "lookup"), { value: 0.3, base: 200 });
  assert.deepEqual(chainedShare(timelines, "prep", "write"), { value: 0.2, base: 200 });
  assert.deepEqual(chainedShare(timelines, "write", "prep"), { value: 0, base: 200 });
  const fixed = { read: "fixed_call_share" as const, toolId: "lookup" };
  const chained = { read: "chained_share" as const, toolId: "prep", next: "write" };
  assert.deepEqual(measureTarget(fixed, timelines), { value: 0.3, base: 200 });
  assert.deepEqual(measureTarget(chained, timelines), { value: 0.2, base: 200 });
  assert.deepEqual(parseTargetSpec(JSON.parse(JSON.stringify(fixed))), fixed);
  assert.deepEqual(parseTargetSpec(JSON.parse(JSON.stringify(chained))), chained);
  assert.equal(parseTargetSpec({ read: "chained_share", toolId: "prep" }), null);
  assert.equal(fixedCallShare([], "lookup"), null);
  // The issue's own target names the same reading.
  const problems = analyzeProblems(rows, WINDOW).problems;
  assert.deepEqual(
    problems.find((one) => one.kind === "fixed_call")?.evidence?.target?.spec,
    fixed,
  );
  assert.deepEqual(
    problems.find((one) => one.kind === "chained_calls")?.evidence?.target?.spec,
    chained,
  );
});

test("with coverage, one-call runs of a tool that are a tenth of all runs are listed though other tools make one-call runs too: no cause while the arguments differ", () => {
  const two = [
    ...runs("one", 60, oneCall("lookup")),
    ...runs("else", 40, oneCall("search")),
    ...runs("work", 140, work),
  ];
  const timelines = buildTimelines(two);
  assert.deepEqual([...detectFixedSteps(timelines).facts.keys()], []);
  assert.deepEqual(
    [...detectFixedSteps(timelines, undefined, true).facts.keys()],
    ["fixed_call:lookup"],
  );
  const listed = analyzeProblems(two, { ...WINDOW, coverage: true }).problems.find(
    (problem) => problem.id === "fixed_call:lookup",
  );
  assert.equal(listed?.tier, "hypothesis");
  assert.equal(listed?.metrics.fixedDecision, false);
  assert.equal(
    analyzeProblems(two, WINDOW).problems.some((problem) => problem.kind === "fixed_call"),
    false,
  );
});
