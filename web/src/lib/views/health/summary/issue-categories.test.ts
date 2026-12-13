import assert from "node:assert/strict";
import { test } from "node:test";
import type { PillarReading } from "@/lib/readings/trace-signals/health-pillars";
import { healthScoreView, scoredIssues } from "@/lib/readings/trace-signals/health-score";
import type { SignalKind, SignalView } from "@/lib/readings/trace-signals/view";
import {
  type IssueCategory,
  issueCategories,
  orderedCategories,
  topFix,
} from "@/lib/views/health/issue-categories";
import { issueRows } from "@/lib/views/health/issue-rows";
import { signal } from "@/lib/views/health/workflows-view-fixtures";

const sig = (id: string, kind: SignalKind, totalTurns: number): SignalView => ({
  ...signal(id, kind, "tool", `tool_${id}`, [`tool_${id}`]),
  evidence: { chart: null, turns: [], totalTurns },
});

function read(
  signals: readonly SignalView[],
  {
    tooEarly = [],
    pillars = [],
    scored = true,
    metrics = {},
  }: {
    tooEarly?: readonly SignalView[];
    pillars?: readonly PillarReading[];
    scored?: boolean;
    metrics?: Readonly<Record<string, unknown>>;
  } = {},
) {
  const score = scored
    ? healthScoreView(
        scoredIssues(
          signals.map(({ evidence, ...rest }) => ({
            ...rest,
            totalTurns: evidence.totalTurns,
            metrics,
          })),
        ),
        100,
        [],
        pillars,
      )
    : null;
  const rows = issueRows({ projectId: "p1", signals, tooEarly, tasks: [], fixes: [], score });
  return { score, rows, categories: issueCategories(rows, score) };
}

const brief = (categories: readonly IssueCategory[]) =>
  categories.map((c) => [c.level, c.lost, c.rows.map((row) => row.kind), c.issues, c.healthy]);

test("each issue is in its level, worst level first, and the lost points are the score's", () => {
  const { score, categories } = read(
    [sig("b", "long_turn", 20), sig("a", "error_loop", 20), sig("c", "unused_tool", 0)].map((s) =>
      s.kind === "unused_tool" ? { ...s, severity: 0 } : s,
    ),
  );
  assert.equal(score?.value, 76);
  assert.deepEqual(brief(categories), [
    ["breaks", 20, ["error_loop"], 1, false],
    ["misleads", 0, [], 0, true],
    ["wastes", 4, ["long_turn"], 1, false],
    ["tidies", 0, ["unused_tool"], 1, false],
  ]);
  assert.deepEqual(
    categories.map((c) => c.label),
    ["Failing turns", "Detours and corrections", "Wasted calls and time", "Tidying"],
  );
});

test("inside a level the rows keep their order: most points first", () => {
  const { categories } = read([sig("a", "empty_result", 5), sig("b", "error_loop", 25)]);
  assert.deepEqual(
    categories[0]?.rows.map((row) => row.kind),
    ["error_loop", "empty_result"],
  );
});

test("no issues: every category is healthy", () => {
  const { categories } = read([]);
  assert.deepEqual(brief(categories), [
    ["breaks", 0, [], 0, true],
    ["misleads", 0, [], 0, true],
    ["wastes", 0, [], 0, true],
    ["tidies", 0, [], 0, true],
  ]);
});

test("a measured rate loses points in its own level, with no issue", () => {
  const { score, categories } = read([], {
    pillars: [{ pillar: "ended", good: 0.8, n: 100 }],
  });
  assert.equal(score?.value, 88);
  assert.deepEqual(brief(categories)[0], ["breaks", 12, [], 0, false]);
  assert.deepEqual(categories[0]?.rates, [
    { pillar: "ended", label: "Runs end well", good: 0.8, n: 100 },
  ]);
});

test("every measured rate is in its level", () => {
  const pillars: PillarReading[] = [
    { pillar: "ended", good: 1, n: 50 },
    { pillar: "top_5", good: 1, n: 50 },
    { pillar: "corrections", good: 1, n: 50 },
    { pillar: "tasks", good: 1, n: 50 },
    { pillar: "calls", good: 1, n: 50 },
  ];
  assert.deepEqual(
    read([], { pillars }).categories.map((c) => c.rates.map((rate) => rate.pillar)),
    [["ended", "tasks"], ["top_5", "corrections"], ["calls"], []],
  );
});

test("no score: the rows still group, with no points and no rates", () => {
  const { categories } = read([sig("a", "error_loop", 20)], { scored: false });
  assert.deepEqual(brief(categories), [
    ["breaks", null, ["error_loop"], 1, false],
    ["misleads", null, [], 0, true],
    ["wastes", null, [], 0, true],
    ["tidies", null, [], 0, true],
  ]);
  assert.ok(categories.every((c) => c.rates.length === 0));
});

test("an early row stays in its category, counted apart, and costs no points", () => {
  const { score, categories } = read([], { tooEarly: [sig("a", "tool_switch", 3)] });
  assert.equal(score?.value, 100);
  const [, misleads] = categories;
  assert.deepEqual(
    [misleads?.lost, misleads?.issues, misleads?.early, misleads?.rows.length, misleads?.healthy],
    [0, 0, 1, 1, false],
  );
});

test("an unknown tool whose calls ran is listed and costs no points", () => {
  const { score, rows, categories } = read([sig("a", "unknown_tool", 20)], {
    metrics: { toolStanding: "succeeded" },
  });
  assert.equal(score?.value, 100);
  assert.equal(rows[0]?.points, 0);
  assert.deepEqual(brief(categories)[0], ["breaks", 0, ["unknown_tool"], 1, false]);
});

const category = (level: IssueCategory["level"], issues: number, lost: number | null) => ({
  level,
  issues,
  lost,
});

test("consoleRevamp: categories with issues come first, most points lost first; empty ones keep their order", () => {
  const ordered = orderedCategories([
    category("breaks", 0, 0),
    category("misleads", 2, 2),
    category("wastes", 0, 3),
    category("tidies", 5, 4),
  ]);
  assert.deepEqual(
    ordered.map((c) => c.level),
    ["tidies", "misleads", "breaks", "wastes"],
  );
  // Ties keep the levels' order, worst first; no score reads as no points.
  assert.deepEqual(
    orderedCategories([category("breaks", 1, null), category("misleads", 3, null)]).map(
      (c) => c.level,
    ),
    ["breaks", "misleads"],
  );
});

const fixRow = (key: string, points: number | undefined, href: string | null, tone = "watch") => ({
  key,
  points,
  tone: tone as "watch" | "fix_now" | "early",
  fixes: href
    ? [{ id: key, title: key, href, applied: false, description: false, issueIds: [key] }]
    : [],
});

test("the top fix is the fix of the issue worth the most points", () => {
  assert.equal(
    topFix([fixRow("a", 1, "/fix/a"), fixRow("b", 3, "/fix/b"), fixRow("c", 2, "/fix/c")])?.href,
    "/fix/b",
  );
  // An issue with no fix, an applied fix or a too-early issue is passed over.
  assert.equal(
    topFix([
      fixRow("a", 9, null),
      fixRow("e", 8, "/fix/e", "early"),
      {
        ...fixRow("d", 7, "/fix/d"),
        fixes: [{ ...fixRow("d", 7, "/fix/d").fixes[0]!, applied: true }],
      },
      fixRow("b", 2, "/fix/b"),
    ])?.href,
    "/fix/b",
  );
  assert.equal(topFix([fixRow("a", 1, null)]), null);
  // Without points (no score) the first listed wins: rows come worst first.
  assert.equal(
    topFix([fixRow("a", undefined, "/fix/a"), fixRow("b", undefined, "/fix/b")])?.href,
    "/fix/a",
  );
});
