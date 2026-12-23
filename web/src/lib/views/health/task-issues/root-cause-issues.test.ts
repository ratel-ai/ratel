import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProblemKind } from "@/lib/readings/trace-problems/types";
import type { RootCause } from "@/lib/views/traces/sentiment/page-kinds";
import type { TaskIssuesReport } from "./load";
import { rootCauseIssues } from "./root-cause-issues";

/** The issue each root cause opens, from the main issues of its own tasks. */

const issue = (kind: ProblemKind, subjectKey: string, toolIds: string[]) =>
  ({ id: `${kind}:${subjectKey}`, kind, subjectKey, toolIds, metrics: {} }) as never;
const report = (main: Record<string, string | null>) =>
  ({
    projectId: "p1",
    windowDays: 30,
    matched: new Map(Object.entries(main).map(([id, one]) => [id, { main: one, also: [] }])),
    issues: [
      issue("retry_while_failing", "track|boom", ["track"]),
      issue("ended_on_failure", "search", ["search"]),
      issue("tool_pending", "runs", []),
    ],
    abilities: { rows: [{ id: "missing_ability:a", title: "People ask to book rentals" }] },
  }) as unknown as TaskIssuesReport;
const row = (cause: RootCause | null, tool: string | null, taskIds: string[]) => ({
  key: `${cause ?? ""}|${tool ?? ""}`,
  cause,
  tool,
  taskIds,
});

test("a cause opens the main issues of its tasks, most tasks first, each about its own tool", () => {
  const got = rootCauseIssues(
    [
      {
        key: "not_completed:failed_call",
        rows: [
          row("tool_fault", "track", ["t1", "t2", "t3"]),
          // Two tools failed in t3: under the other one, the issue about `track` is not named.
          row("tool_fault", "search", ["t3", "t4"]),
        ],
      },
    ],
    report({
      t1: "retry_while_failing:track|boom",
      t2: "retry_while_failing:track|boom",
      t3: "retry_while_failing:track|boom",
      t4: "ended_on_failure:search",
    }),
  );
  assert.deepEqual(
    Object.entries(got).map(([key, list]) => [key, list.map((one) => [one.id, one.tasks])]),
    [
      ["not_completed:failed_call:tool_fault|track", [["retry_while_failing:track|boom", 3]]],
      ["not_completed:failed_call:tool_fault|search", [["ended_on_failure:search", 1]]],
    ],
  );
  assert.equal(
    got["not_completed:failed_call:tool_fault|search"]?.[0]?.href,
    "/project/p1/health?days=30&peek=ended_on_failure%3Asearch",
  );
});

test("a silent cause opens the issue of its rule, and could_not_do its abilities", () => {
  const got = rootCauseIssues(
    [
      { key: "a", rows: [row("tool_pending", null, ["t1"])] },
      { key: "b", rows: [row("could_not_do", null, ["t2"])] },
    ],
    report({ t1: "tool_pending:runs", t2: "missing_ability:a" }),
  );
  assert.deepEqual(Object.keys(got), ["a:tool_pending|", "b:could_not_do|"]);
  assert.equal(got["b:could_not_do|"]?.[0]?.title, "People ask to book rentals");
});

test("no link for a claim, a person who left, wrong work, or an issue that is not listed", () => {
  const got = rootCauseIssues(
    [
      { key: "a", rows: [row("claimed_without_action", null, ["t1"])] },
      { key: "b", rows: [row("abandoned", null, ["t2"])] },
      { key: "c", rows: [row(null, null, ["t3"])] },
      { key: "d", rows: [row("tool_fault", "track", ["t4"])] },
    ],
    report({ t1: null, t2: null, t3: null, t4: "error_group:track|not-listed" }),
  );
  assert.deepEqual(got, {});
});
