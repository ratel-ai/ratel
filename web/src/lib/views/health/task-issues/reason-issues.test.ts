import assert from "node:assert/strict";
import { test } from "node:test";
import type { TaskIssuesReport } from "./load";
import { reasonIssues } from "./reason-issues";

/** The issues behind each reason, named and opened as the Issues list does. */

const issue = (kind: string, subjectKey: string, toolIds: string[]) =>
  ({ id: `${kind}:${subjectKey}`, kind, subjectKey, toolIds, metrics: {} }) as never;
const report = (main: Record<string, string | null>) =>
  ({
    projectId: "p1",
    windowDays: 30,
    mayRead: true,
    matched: new Map(Object.entries(main).map(([id, one]) => [id, { main: one, also: [] }])),
    issues: [
      issue("error_group", "track|a", ["track"]),
      issue("error_group", "track|b", ["track"]),
      issue("tool_pending", "runs", []),
    ],
    abilities: {
      rows: [
        {
          id: "missing_ability:a",
          title: "People ask to book rentals, but the agent has no tool for it",
          ability: "book rentals",
          other: false,
        },
      ],
    },
  }) as unknown as TaskIssuesReport;
const group = (key: string, taskIds: string[], examples: string[] = []) => ({
  key,
  taskIds,
  rows: [
    {
      examples: examples.map((taskId, at) => ({ taskId, endedAt: `2026-12-0${at + 1}` })) as never,
    },
  ],
});

test("a reason's issues and its tasks in no issue add up to its tasks", () => {
  const got = reasonIssues(
    [group("not_completed:could_not_do", ["t1", "t2", "t3", "t4"], ["t3", "t4", "t1"])],
    report({ t1: "missing_ability:a", t2: "missing_ability:a", t3: null, t4: "gone:x" }),
  )["not_completed:could_not_do"];
  assert.deepEqual(
    got?.issues.map((one) => [one.title, one.tasks, one.href]),
    [["No tool to book rentals", 2, "/project/p1/health?days=30&peek=missing_ability%3Aa"]],
  );
  // An issue the list does not show is no issue here; the newest task comes first.
  assert.equal(got?.rest, 2);
  assert.deepEqual(got?.restTaskIds, ["t4", "t3"]);
  assert.deepEqual(got?.restWhy, [{ why: "no_failed_call", tasks: 2 }]);
});

test("issues that one listed row tells are one line, with the row's name and panel", () => {
  const home = { peek: "issue:s1", title: "Retries after errors · track" };
  const got = reasonIssues(
    [group("not_completed:failed_call", ["t1", "t2", "t3"])],
    report({ t1: "error_group:track|a", t2: "error_group:track|b", t3: "tool_pending:runs" }),
    { "error_group:track|a": home, "error_group:track|b": home },
  )["not_completed:failed_call"];
  assert.deepEqual(
    got?.issues.map((one) => [one.id, one.title, one.tasks]),
    [
      ["issue:s1", "Retries after errors · track", 2],
      ["tool_pending:runs", "Stopped before a tool ran", 1],
    ],
  );
  assert.equal(got?.rest, 0);
});
