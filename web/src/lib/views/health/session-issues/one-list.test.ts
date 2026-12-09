import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import type { FeatureFlagDeps } from "@/lib/platform/experimental-features";
import { PROBLEM_GROUPS } from "@/lib/readings/trace-problems/groups";
import { SIGNAL_KINDS } from "@/lib/readings/trace-signals/view";
import { issue } from "@/lib/views/fixes/test-fixtures";
import { HEALTH_ONE_ISSUE_LIST_FLAG, healthOneIssueListEnabled } from "./gate";
import { oneListRows } from "./one-list";
import type { IssueRow, ProblemsPageModel } from "./page-model";
import { DEFAULT_PROBLEMS_QUERY } from "./paths";
import {
  healthIssueRows,
  type MatchableIssue,
  ONE_LIST_OUT_REASONS,
  ONE_LIST_PLACEMENT,
  oneIssueList,
  oneListGroup,
} from "./signal-rows";

/**
 * The one issue list (`healthOneIssueList`): every kind of Agent health issue is under one of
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

test("by share, Agent health's rows come after the session issues with a share, worst first", () => {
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
    ["s1", "s3", "health:bad", "health:mild", "s2"],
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
  const sessionRow = { id: "slow_call:x", sessions: 2, occurrences: 4, waste: { share: 1 } };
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
  assert.equal(HEALTH_ONE_ISSUE_LIST_FLAG, "healthOneIssueList");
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
