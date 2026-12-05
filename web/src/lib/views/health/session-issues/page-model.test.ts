import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { analyzeProblems, compareProblems } from "@/lib/readings/trace-problems/analyze";
import { PROBLEM_GROUPS, problemGroup } from "@/lib/readings/trace-problems/groups";
import { testSession } from "@/lib/readings/trace-problems/testing";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import {
  buildProblemsPage,
  EMPTY_PROBLEM_ANALYSIS,
  FOCUS_TARGET,
  type IssueRow,
  MAX_BURST_ROWS,
} from "./page-model";
import {
  DEFAULT_PROBLEMS_QUERY,
  PROBLEM_SORTS,
  type ProblemsQuery,
  parseProblemsQuery,
} from "./paths";

/**
 * The page model over the session issues demo's reading, with a few sessions
 * that sent no model call: every list in every order the URL can ask for, the
 * kind filter, and what is left out of a row.
 */

const DAY = 86_400_000;
const ANCHOR = Date.UTC(2026, 10, 9, 12);
const demo = buildProblemsDemo({ anchorMs: ANCHOR });
/** Sessions that sent no model call, failing in a way no priced session does: an error group with no cost. */
const unpriced = Array.from(
  { length: 8 },
  (_, i) =>
    testSession(`ses-unpriced-${i}`, ANCHOR - 2 * DAY + i * 3_600_000)
      .call("ledger_export", { error: "export quota exceeded for this workspace" })
      .call("ledger_export").rows,
);
const analysis = analyzeProblems([...problemsDemoRows(demo.events), ...unpriced.flat()], {
  thresholds: resolveProblemThresholds({}),
  windowMs: PROBLEMS_DEMO_DAYS * DAY,
});
const page = (query: Partial<ProblemsQuery> = {}) =>
  buildProblemsPage({ projectId: "p1", query: { ...DEFAULT_PROBLEMS_QUERY, ...query }, analysis });

type Figure<T> = (row: T) => number | null;

/** The figure each sort orders by, said again here so the model is checked against the brief and not against itself. */
const FIGURES = {
  issues: {
    share: (row) => row.waste?.share ?? null,
    sessions: (row) => row.sessions,
    times: (row) => row.occurrences,
  } satisfies Record<(typeof PROBLEM_SORTS.issues)[number], Figure<IssueRow>>,
};

/** Rows with a figure are in the direction asked for, and every row without one comes after them. */
function assertOrdered<T>(
  rows: readonly T[],
  figure: Figure<T>,
  dir: "asc" | "desc",
  label: string,
): void {
  const values = rows.map(figure);
  const firstNull = values.indexOf(null);
  const known = (firstNull === -1 ? values : values.slice(0, firstNull)) as number[];
  assert.ok(
    values.slice(known.length).every((value) => value === null),
    `${label}: a row without the figure comes before one with it`,
  );
  for (let i = 1; i < known.length; i += 1) {
    assert.ok(
      dir === "asc" ? known[i - 1]! <= known[i]! : known[i - 1]! >= known[i]!,
      `${label}: row ${i} is out of order`,
    );
  }
}

test("the demo has what the orders need: rows with and without cost in every list", () => {
  const both = (values: readonly (number | null)[]) =>
    values.includes(null) && values.some((value) => value !== null);
  assert.ok(both(analysis.problems.map((row) => row.costUsd)));
  assert.ok(both(analysis.errors.map((row) => row.costUsd)));
});

test("every list comes back in the order the URL asks for, both ways", () => {
  for (const dir of ["asc", "desc"] as const) {
    for (const sort of PROBLEM_SORTS.issues) {
      const { list } = page({ view: "issues", sort, dir });
      assert.ok(list.view === "issues" && list.rows.length === analysis.problems.length);
      assertOrdered(list.rows, FIGURES.issues[sort], dir, `issues by ${sort} ${dir}`);
    }
  }
});

test("an issue carries the Pareto's own figures for it, so the list and Fix these first agree", () => {
  const issues = page().list;
  assert.ok(issues.view === "issues");
  const byId = new Map(analysis.waste.causes.map((cause) => [cause.problemId, cause]));
  for (const row of issues.rows) {
    const cause = byId.get(row.id);
    if (!cause) {
      assert.equal(row.waste, null, `${row.id}: no waste of its own`);
      continue;
    }
    assert.deepEqual(row.waste, {
      share: cause.share,
      wastedCalls: cause.wastedCalls,
      wastedMs: cause.wastedMs,
      wastedBytes: cause.wastedBytes,
      failedCalls: cause.failedCalls,
      tokens: cause.tokens,
      costUsd: cause.costUsd,
    });
  }
  // The few causes of Fix these first are the list's first rows, in the same order.
  const focus = page().focus!;
  assert.deepEqual(
    issues.rows.slice(0, focus.causes.length).map((row) => row.id),
    focus.causes.map((cause) => cause.problemId),
  );
  // A link to a sort the list no longer has reads as the default.
  for (const sort of ["severity", "tokens", "cost", "last_seen"])
    assert.equal(parseProblemsQuery({ sort }, 90).sort, "share", sort);
});

test("the default order: issues by their share of the waste", () => {
  const issues = page().list;
  assert.ok(issues.view === "issues");
  assertOrdered(issues.rows, FIGURES.issues.share, "desc", "issues by share");
  // Rows with no share of their own come last, the worst first, whichever way the share runs.
  for (const dir of ["asc", "desc"] as const) {
    const rows = page({ view: "issues", sort: "share", dir }).list.rows as readonly IssueRow[];
    const none = rows.filter((row) => row.waste === null).map((row) => row.id);
    assert.ok(none.length > 0);
    assert.deepEqual(
      rows.slice(-none.length).map((row) => row.id),
      none,
    );
    assert.deepEqual(
      none,
      [...analysis.problems]
        .sort(compareProblems)
        .filter((problem) => none.includes(problem.id))
        .map((problem) => problem.id),
    );
  }
});

test("the kind filter narrows the rows and keeps the whole list's count", () => {
  const all = page();
  const slow = page({ kind: "slow_call", sort: "times" });
  assert.ok(
    slow.list.view === "issues" &&
      slow.list.rows.length > 0 &&
      slow.list.rows.length < analysis.problems.length,
  );
  assert.ok(slow.list.rows.every((row) => row.kind === "slow_call"));
  assert.deepEqual(slow.counts, all.counts);
  assert.deepEqual(slow.counts, { issues: analysis.problems.length });
  assert.deepEqual(slow.kinds, all.kinds);
  assert.equal(
    slow.kinds.find((entry) => entry.kind === "slow_call")!.count,
    slow.list.rows.length,
  );
  assert.equal(
    slow.kinds.reduce((total, entry) => total + entry.count, 0),
    analysis.problems.length,
  );
});

test("an issue carries its newest bursts, and no row carries its session ids", () => {
  const issue = page({ kind: "error_burst" }).list.rows[0]!;
  const group = analysis.errors.find((entry) => `error_burst:${entry.id}` === issue.id)!;
  assert.ok(issue.bursts.length > 0 && issue.bursts.length <= MAX_BURST_ROWS);
  assert.deepEqual(issue.bursts[0]!.examples, group.incidents[0]!.examples);
  assert.doesNotMatch(JSON.stringify(page().list.rows), /"sessionIds"|"incidents"/);
});

test("a window with no session is empty, and a reading with sessions is ready", () => {
  const empty = buildProblemsPage({
    projectId: "p1",
    query: DEFAULT_PROBLEMS_QUERY,
    analysis: EMPTY_PROBLEM_ANALYSIS,
  });
  assert.equal(empty.state, "empty");
  assert.deepEqual(empty.counts, { issues: 0 });
  assert.deepEqual(empty.list, { view: "issues", rows: [] });
  assert.deepEqual(empty.groups, []);
  assert.equal(empty.totals.costUsd, null);
  assert.deepEqual(empty.sent, { tokens: false, tokensMeasured: false, args: false });
  assert.deepEqual(page().sent, { tokens: true, tokensMeasured: true, args: true });
  assert.equal(page().state, "ready");
  assert.equal(page().capped, null);
  const capped = buildProblemsPage({
    projectId: "p1",
    query: DEFAULT_PROBLEMS_QUERY,
    analysis,
    capped: { rowLimit: 10, since: 5 },
  });
  assert.deepEqual(capped.capped, { rowLimit: 10, since: 5 });
});

test("every issue is in one group, listed together in one order; a group narrows the list and keeps the counts", () => {
  const all = page();
  assert.ok(all.list.view === "issues");
  const { rows } = all.list;
  for (const row of rows) {
    assert.equal(row.group, problemGroup(row));
    assert.ok(!row.also.includes(row.group));
  }
  assert.deepEqual(
    all.groups,
    PROBLEM_GROUPS.flatMap((group) => {
      const count = rows.filter((row) => row.group === group).length;
      return count > 0 ? [{ group, count }] : [];
    }),
  );

  // One group: only its issues, in the whole list's order, and the counts beside the switch stay the whole list's.
  const group = all.groups[0]!.group;
  const one = page({ group });
  assert.ok(one.list.view === "issues");
  assert.ok(one.list.rows.length > 0 && one.list.rows.every((row) => row.group === group));
  assert.deepEqual(
    one.list.rows.map((row) => row.id),
    rows.filter((row) => row.group === group).map((row) => row.id),
  );
  assert.deepEqual(one.groups, all.groups);
});

test("Fix these first takes as many issues as it takes to reach 80% of the waste, with no fixed limit", () => {
  const focus = page().focus!;
  assert.ok(
    focus.share >= FOCUS_TARGET || focus.causes.length === focus.causeCount,
    `${focus.causes.length} issues make ${focus.share}`,
  );
  // The fewest: one fewer would fall short.
  const before = focus.causes.slice(0, -1).reduce((total, cause) => total + cause.share, 0);
  assert.ok(before < FOCUS_TARGET);
});

test("the Pareto is over every listed issue: one bar each, the shares adding up to the whole", () => {
  const model = page();
  const focus = model.focus!;
  assert.equal(focus.causeCount, analysis.problems.length);
  assert.equal(
    focus.bars.reduce((total, bar) => total + (bar.to - bar.from + 1), 0),
    analysis.problems.length,
  );
  assert.ok(
    Math.abs(analysis.waste.causes.reduce((total, cause) => total + cause.share, 0) - 1) < 1e-9,
  );
  // An issue with no waste of its own is a bar of nothing, after every issue with some.
  const empty = focus.bars.filter((bar) => bar.share === 0);
  assert.ok(focus.bars.slice(focus.bars.length - empty.length).every((bar) => bar.share === 0));
});
