import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import type { FeatureFlagDeps } from "@/lib/platform/experimental-features";
import { PROBLEM_GROUPS } from "@/lib/readings/trace-problems/groups";
import { SIGNAL_KINDS } from "@/lib/readings/trace-signals/view";
import { issue } from "@/lib/views/fixes/test-fixtures";
import { HEALTH_ONE_ISSUE_LIST_FLAG, healthOneIssueListEnabled } from "./gate";
import {
  archivedCount,
  buildOneIssueList,
  type OneIssueListModel,
  oneListPareto,
  oneListRows,
  oneListShown,
  paretoSentence,
} from "./one-list";
import type { IssueRow, ProblemsPageModel } from "./page-model";
import { DEFAULT_PROBLEMS_QUERY } from "./paths";
import {
  HEALTH_CALLS,
  healthCalls,
  healthIssueRows,
  type MatchableIssue,
  ONE_LIST_OUT_REASONS,
  ONE_LIST_PLACEMENT,
  oneIssueList,
  oneListGroup,
} from "./signal-rows";

/**
 * The one issue list (`sessionIssues`): every kind of Agent health issue is under one of
 * the 7 groups or out for a stated reason, each open issue is in the list once (a row, or folded
 * into the session issue that tells it), and both sources sort together.
 */

const session = (id: string, kind: MatchableIssue["kind"], toolIds: string[]): MatchableIssue => ({
  id,
  kind,
  toolIds,
  metrics: {},
});

test("every kind of Agent health issue has a group in the one list, or a stated reason to stay out", () => {
  for (const kind of SIGNAL_KINDS) {
    const place = ONE_LIST_PLACEMENT[kind];
    assert.ok(place !== null, `${kind} has neither a group nor a reason to stay out`);
    assert.ok(
      (PROBLEM_GROUPS as readonly string[]).includes(place) || place in ONE_LIST_OUT_REASONS,
      kind,
    );
  }
  assert.deepEqual(
    SIGNAL_KINDS.filter((kind) => oneListGroup(kind) === null),
    ["fragmented_intents", "cooccurring_intents", "telemetry_gap"],
  );
  assert.deepEqual(
    [
      "release_failing",
      "gave_up_after_failure",
      "tool_mostly_failing",
      "caller_misuse",
      "stalled_calls",
    ].map(oneListGroup),
    ["errors", "errors", "tools", "tools", "latency"],
  );
});

test("each open issue is in the one list once: a row, or folded into the session issue that tells it", () => {
  const issues = SIGNAL_KINDS.map((kind, index) =>
    issue({ id: `i-${index}`, kind, toolIds: [`tool_${index}`] }),
  );
  const loop = issue({ id: "loop", kind: "error_loop", toolIds: ["flaky_api"] });
  const { rows, matched } = healthIssueRows(
    "p",
    [...issues, loop],
    [session("error_group:flaky_api|k", "error_group", ["flaky_api"])],
    { oneList: true },
  );
  const listed = [
    ...rows.map((row) => row.signalId),
    ...Object.values(matched).flatMap((all) => all.map((one) => one.signalId)),
  ];
  assert.equal(new Set(listed).size, listed.length);
  const out = new Set(["fragmented_intents", "cooccurring_intents", "telemetry_gap"]);
  assert.deepEqual(
    [...listed].sort(),
    [...issues.filter((one) => !out.has(one.kind)).map((one) => one.id), "loop"].sort(),
  );
  assert.deepEqual(
    matched["error_group:flaky_api|k"]?.map((one) => one.signalId),
    ["loop"],
  );
  // The one list carries the figures both sources sort by.
  const first = rows[0]!;
  assert.deepEqual([first.severity, first.impact, first.n, first.totalTurns], [0.3, 10, 20, 20]);
});

test("an issue that tells an error not listed itself stays a row, and is that error's home", () => {
  const retry = (id: string, tool: string, share: number) =>
    issue({ id, kind: "identical_retry", toolIds: [tool], subjectKey: tool, metrics: { share } });
  const { rows, matched } = healthIssueRows(
    "p",
    [
      retry("most", "search", 0.8),
      retry("some", "read", 0.2),
      retry("other", "write", 0.9),
      issue({ id: "loop", kind: "error_loop", toolIds: ["read"] }),
    ],
    [],
    {
      oneList: true,
      unlisted: [
        session("error_group:search|k", "error_group", ["search"]),
        session("error_group:read|k", "error_group", ["read"]),
      ],
    },
  );
  assert.deepEqual(rows.map((row) => row.signalId).sort(), ["loop", "most", "other", "some"]);
  assert.deepEqual(
    Object.entries(matched).map(([id, all]) => [id, all.map((one) => one.signalId)]),
    [
      ["error_group:search|k", ["most"]],
      ["error_group:read|k", ["loop"]],
    ],
  );
});

test("without the one list, the rows are as before: the same kinds, without the sort figures", () => {
  const issues = ["release_failing", "magnet"].map((kind, index) =>
    issue({ id: `i-${index}`, kind, toolIds: [`tool_${index}`] }),
  );
  const { rows } = healthIssueRows("p", issues, []);
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["magnet"],
  );
  assert.equal("severity" in rows[0]!, false);
});

const row = (id: string, share: number | null, times: number) =>
  ({ id, share, times }) as { id: string; share: number | null; times: number };

test("rows that count no calls come after the ranked ones: the session issues first, then Agent health's worst first", () => {
  const { rows: health } = healthIssueRows(
    "p",
    [
      issue({ id: "mild", kind: "magnet", toolIds: ["a"], severity: 0.2 }),
      issue({ id: "bad", kind: "dead_tool", toolIds: ["b"], severity: 0.6 }),
    ],
    [],
    { oneList: true },
  );
  const list = oneIssueList([row("s1", 0.7, 3), row("s2", null, 50), row("s3", 0.3, 9)], health, {
    by: "share",
    dir: "desc",
    figure: (one) => one.share,
  });
  assert.deepEqual(
    list.map((one) => one.id),
    ["s1", "s3", "s2", "health:bad", "health:mild"],
  );
  const byTimes = oneIssueList([row("s1", 0.7, 3), row("s2", null, 50)], health, {
    by: "times",
    dir: "desc",
    figure: (one) => one.times,
  });
  // Times counts both: Agent health's rows sort in by theirs (20 each).
  assert.deepEqual(
    byTimes.map((one) => one.id),
    ["s2", "health:bad", "health:mild", "s1"],
  );
});

test("a group narrows both sources, a kind leaves Agent health's rows out", () => {
  const sessionRow = {
    id: "slow_call:x",
    sessions: 2,
    occurrences: 4,
    waste: { share: 1, wastedCalls: 30 },
  };
  const page = {
    state: "ready",
    projectId: "p",
    query: DEFAULT_PROBLEMS_QUERY,
    list: { view: "issues", rows: [sessionRow] },
  } as unknown as ProblemsPageModel;
  const health = healthIssueRows(
    "p",
    [
      issue({ id: "slow", kind: "stalled_calls", toolIds: ["y"] }),
      issue({ id: "tool", kind: "magnet", toolIds: ["z"] }),
    ],
    [],
    { oneList: true },
  );
  const ids = (query = DEFAULT_PROBLEMS_QUERY) =>
    oneListRows(page, health, query).map((one) => (one as IssueRow).id);
  assert.deepEqual(ids(), ["slow_call:x", "health:slow", "health:tool"]);
  assert.deepEqual(ids({ ...DEFAULT_PROBLEMS_QUERY, group: "latency" }), [
    "slow_call:x",
    "health:slow",
  ]);
  assert.deepEqual(ids({ ...DEFAULT_PROBLEMS_QUERY, kind: "slow_call" }), ["slow_call:x"]);
});

test("the one list is off without an organization or with the switch off, on when the switch is", async () => {
  assert.equal(HEALTH_ONE_ISSUE_LIST_FLAG, "sessionIssues");
  assert.equal(await healthOneIssueListEnabled(null), false);
  const config = resolveConfig();
  const port = (on: boolean): Partial<FeatureFlagDeps> => ({
    config,
    port: {
      enabled: async () => {
        if (!on) throw new Error("unreadable");
        return true;
      },
    } as unknown as FeatureFlagDeps["port"],
  });
  assert.equal(await healthOneIssueListEnabled({ id: "org" }, port(false)), false);
  assert.equal(await healthOneIssueListEnabled({ id: "org" }, port(true)), true);
});

const PARETO_ISSUES = [
  issue({ id: "loop", kind: "error_loop", toolIds: ["a"], metrics: { errors: 40 } }),
  issue({
    id: "slow",
    kind: "latency_outlier",
    toolIds: ["b"],
    metrics: { slowShare: 0.5, calls: 20 },
  }),
  issue({ id: "blocked", kind: "blocked_action", toolIds: ["c"], impact: 5 }),
  issue({ id: "pad", kind: "padding_share", toolIds: ["d"], impact: 900 }),
];

test("every Agent health kind is counted in calls or not, and a kind's calls are what its detector counts", () => {
  const counted = SIGNAL_KINDS.filter((kind) => HEALTH_CALLS[kind] !== null);
  const notCounted = SIGNAL_KINDS.filter((kind) => HEALTH_CALLS[kind] === null);
  assert.equal(counted.length + notCounted.length, SIGNAL_KINDS.length);
  assert.deepEqual(Object.keys(HEALTH_CALLS).sort(), [...SIGNAL_KINDS].sort());
  // Tools, listings and tokens are no calls: nothing is made up for them.
  for (const kind of [
    "unused_tool",
    "padding_share",
    "dead_tool",
    "magnet",
    "token_heavy",
  ] as const)
    assert.ok(notCounted.includes(kind), kind);
  assert.deepEqual(
    PARETO_ISSUES.map((one) => healthCalls(one)),
    [40, 10, 5, null],
  );
});

test("the shares of the rows counted in calls add up to 100%, and the sentence counts the Fix first rows", () => {
  const sessionRow = (id: string, wastedCalls: number | null) =>
    ({
      id,
      sessions: 1,
      occurrences: 1,
      waste: wastedCalls === null ? null : { wastedCalls },
    }) as unknown as IssueRow;
  const { rows: health } = healthIssueRows("p", PARETO_ISSUES, [], { oneList: true });
  const rows = oneIssueList(
    [sessionRow("s-big", 100), sessionRow("s-small", 5), sessionRow("s-none", null)],
    health,
    { by: "share", dir: "desc", figure: (one) => one.waste?.wastedCalls ?? null },
  );
  assert.deepEqual(
    rows.map((one) => one.id),
    ["s-big", "health:loop", "health:slow", "s-small", "health:blocked", "s-none", "health:pad"],
  );
  const pareto = oneListPareto(rows);
  const total = [...pareto.shares.values()].reduce((sum, share) => sum + share, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
  assert.equal(pareto.counted, 5);
  assert.equal(pareto.shares.has("s-none") || pareto.shares.has("health:pad"), false);
  // 100 + 40 of 160 calls is 87.5%: past 80% with two.
  assert.deepEqual(
    [...pareto.fixFirst],
    [
      ["s-big", 1],
      ["health:loop", 2],
    ],
  );
  assert.equal(
    paretoSentence(pareto),
    "Of the 5 issues counted in calls, 2 cause 88% of the failed calls. Fix these first. 2 more are not counted in calls.",
  );
});

test("with one issue, or none, the sentence still reads", () => {
  const one = (calls: number[]) =>
    oneListPareto(
      calls.map((wastedCalls, index) => ({
        id: `s${index}`,
        waste: { wastedCalls },
      })) as unknown as IssueRow[],
    );
  assert.equal(paretoSentence(one([])), null);
  assert.equal(
    paretoSentence(one([0])),
    "This issue is not counted in calls, so it is not marked Fix first.",
  );
  assert.equal(
    paretoSentence(one([7])),
    "1 issue causes all the calls that go wrong. Fix it first.",
  );
  assert.equal(
    paretoSentence(one([90, 5, 5])),
    "1 of 3 issues causes 90% of the calls that go wrong. Fix it first.",
  );
  assert.equal(
    paretoSentence(one([50, 50])),
    "These 2 issues cause all the calls that go wrong. Fix these first.",
  );
});

/** The count a sentence names: the number of Fix first rows it asks for. */
function sentenceCount(line: string): number {
  if (/^None of|^This issue is not counted/.test(line)) return 0;
  const of = /^Of the \d+ issues counted in calls, (\d+) /.exec(line);
  if (of) return Number(of[1]);
  if (/^Only 1 issue|^1 issue causes all/.test(line)) return 1;
  return Number(/^(?:These )?(\d+)/.exec(line)?.[1]);
}

test("the sentence names its scope when some rows count no calls, and says all only when every row is counted", () => {
  const rowsOf = (calls: (number | null)[]) =>
    calls.map((wastedCalls, index) => ({
      id: `s${index}`,
      waste: wastedCalls === null ? null : { wastedCalls },
    })) as unknown as IssueRow[];
  const cases: [string, (number | null)[], string][] = [
    [
      "all counted",
      [60, 30, 10],
      "2 of 3 issues cause 90% of the calls that go wrong. Fix these first.",
    ],
    [
      "some not counted",
      [60, 30, 10, 5, null, null],
      "Of the 4 issues counted in calls, 2 cause 86% of the failed calls. Fix these first. 2 more are not counted in calls.",
    ],
    [
      "one counted",
      [12, ...Array.from({ length: 17 }, () => null)],
      "Only 1 issue here is counted in calls: it causes 100% of the failed calls counted. Fix it first. 17 more are not counted in calls.",
    ],
    [
      "none counted",
      [null, null, null],
      "None of the 3 issues here is counted in calls, so none is marked Fix first.",
    ],
  ];
  for (const [name, calls, words] of cases) {
    const pareto = oneListPareto(rowsOf(calls));
    const line = paretoSentence(pareto)!;
    assert.equal(line, words, name);
    assert.equal(sentenceCount(line), pareto.fixFirst.size, name);
    if (calls.includes(null)) assert.doesNotMatch(line, /\ball\b/, name);
  }
});

test("with archiving on, the questions a model read and the issues Ratel's agent found are under Archived, and counted there", () => {
  const read = { id: "model_read:q1", archivedAt: "2026-12-09T10:00:00.000Z" };
  const found = { id: "agent_found:p1", archivedAt: "2026-12-09T10:00:00.000Z" };
  const page = {
    state: "ready",
    projectId: "p1",
    query: DEFAULT_PROBLEMS_QUERY,
    list: { view: "issues", rows: [] },
    archived: [],
    archivedReads: [read],
    archivedFound: [found],
  } as unknown as ProblemsPageModel;
  const model = buildOneIssueList(page, [], null, []);
  assert.deepEqual(model.archived?.reads, [read]);
  assert.deepEqual(model.archived?.found, [found]);
  assert.equal(archivedCount(model.archived), 2);
  // Archiving off: nothing of it.
  const { archived: _off, ...withoutArchive } = page as unknown as Record<string, unknown>;
  assert.equal(
    buildOneIssueList(withoutArchive as unknown as ProblemsPageModel, [], null).archived,
    undefined,
  );
});

test("the one list is shown only when it was read and its page is ready: else Agent health reads its Session issues row", () => {
  const ready = { page: { state: "ready" } } as unknown as OneIssueListModel;
  const unavailable = { page: { state: "unavailable" } } as unknown as OneIssueListModel;
  assert.equal(oneListShown(ready), true);
  assert.equal(oneListShown(unavailable), false);
  assert.equal(oneListShown(null), false);
});
