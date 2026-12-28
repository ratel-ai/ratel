import assert from "node:assert/strict";
import { test } from "node:test";
import type { IssueWhereabouts, ProblemKind } from "@/lib/readings/trace-problems/types";
import { FUSION_CAUSES } from "@/lib/readings/trace-signals/outcomes/kinds";
import { CAUSE_ISSUES } from "./cause-issues";
import {
  countTaskIssues,
  type IssueTask,
  type ListedIssue,
  matchTaskIssues,
  provenByTasks,
} from "./model";

/** Tasks matched to the issues that happened in them, on made-up times. */

const at = (n: number) => new Date(1_000_000 + n);
const task = (over: Partial<IssueTask> & { taskId: string }): IssueTask => ({
  sessionId: "s1",
  startedAt: at(0),
  endedAt: at(100),
  result: "not_completed",
  reason: "failed_call",
  cause: "tool_fault",
  ...over,
});
const issue = (kind: ProblemKind, subjectKey: string, toolId = subjectKey): ListedIssue => ({
  id: `${kind}:${subjectKey}`,
  kind,
  subjectKey,
  toolIds: [toolId],
});
const failedCall = (toolId: string, n: number, sessionId = "s1") => ({
  sessionId,
  at: at(n).getTime(),
  toolId,
  errorGroup: `${toolId}|boom`,
});
const seen = (problemId: string, from: number, to = from, sessionId = "s1") => ({
  problemId,
  sessionId,
  startAt: at(from).getTime(),
  endAt: at(to).getTime(),
});
const match = (
  tasks: IssueTask[],
  issues: ListedIssue[],
  whereabouts: Partial<IssueWhereabouts>,
  abilityOf: Map<string, string> = new Map(),
  unlisted: ListedIssue[] = [],
) =>
  matchTaskIssues({
    tasks,
    issues,
    unlisted,
    minSessions: 5,
    whereabouts: { occurrences: [], failedCalls: [], ...whereabouts },
    abilityOf,
  });

test("a task that ended on a failed call has the error of its last failing call, and the rest apart", () => {
  const issues = [
    issue("error_group", "track|boom", "track"),
    issue("error_group", "search|boom", "search"),
    issue("retry_while_failing", "track|boom", "track"),
    issue("ended_on_failure", "track"),
    issue("slow_call", "track"),
  ];
  const got = match([task({ taskId: "t1" })], issues, {
    failedCalls: [failedCall("track", 90), failedCall("search", 10)],
    occurrences: [
      seen("retry_while_failing:track|boom", 80, 90),
      seen("ended_on_failure:track", 90),
      seen("slow_call:track", 90),
    ],
  }).get("t1");
  assert.equal(got?.main, "error_group:track|boom");
  assert.deepEqual([...(got?.also ?? [])].sort(), [
    "ended_on_failure:track",
    "error_group:search|boom",
    "retry_while_failing:track|boom",
    "slow_call:track",
  ]);
});

test("without the error in the list: the tool that never works, its burst, then the retries of that tool", () => {
  const failedCalls = [failedCall("track", 90)];
  const occurrences = [
    seen("ended_on_failure:track", 90),
    seen("ended_on_failure:other", 90),
    seen("slow_call:track", 90),
  ];
  const rest = [
    issue("ended_on_failure", "track"),
    issue("ended_on_failure", "other"),
    issue("slow_call", "track"),
  ];
  const mainWith = (more: ListedIssue[], list = rest) =>
    match([task({ taskId: "t1" })], [...more, ...list], { failedCalls, occurrences }).get("t1")
      ?.main;
  const burst = issue("error_burst", "track|boom", "track");
  assert.equal(mainWith([burst, issue("never_works", "track")]), "never_works:track");
  assert.equal(mainWith([burst]), "error_burst:track|boom");
  assert.equal(mainWith([]), "ended_on_failure:track");
  // An issue about another tool, or a slow call, never failed the task.
  assert.equal(mainWith([], [rest[1]!, rest[2]!]), null);
});

test("an issue belongs to a task when it happened from its start to its end, in its session", () => {
  const tasks = [
    task({ taskId: "before", startedAt: at(0), endedAt: at(49) }),
    task({ taskId: "edge", startedAt: at(50), endedAt: at(60) }),
    task({ taskId: "after", startedAt: at(61), endedAt: at(90) }),
    task({ taskId: "elsewhere", sessionId: "s2", startedAt: at(0), endedAt: at(90) }),
  ];
  const issues = [issue("error_group", "a|boom", "a"), issue("error_group", "b|boom", "b")];
  const got = match(tasks, issues, { failedCalls: [failedCall("a", 50), failedCall("b", 60)] });
  assert.deepEqual(
    [...got].filter(([, one]) => one.main || one.also.length > 0),
    [["edge", { main: "error_group:b|boom", also: ["error_group:a|boom"] }]],
  );
});

test("a completed task needs a failed call for a main issue; a correction has none", () => {
  const friction = { result: "completed_after_friction" } as const;
  const tasks = [
    task({ taskId: "recovered", ...friction, reason: "recovered_call" }),
    task({ taskId: "corrected", ...friction, reason: "corrected" }),
    task({ taskId: "clean", result: "completed", reason: null }),
    task({ taskId: "unknown", result: "unknown", reason: null }),
  ];
  const got = match(tasks, [issue("error_group", "a|boom", "a")], {
    failedCalls: [failedCall("a", 50)],
  });
  assert.deepEqual(
    [...got].map(([id, one]) => [id, one.main]),
    [
      ["recovered", "error_group:a|boom"],
      ["corrected", null],
      ["clean", null],
      ["unknown", null],
    ],
  );
});

test("each silent cause has the issue that shares its rule, and only that one", () => {
  const issues = [
    ...["time_limit_cut", "tool_pending", "hidden_error", "run_no_answer"].map((kind) =>
      issue(kind as ProblemKind, "runs"),
    ),
    ...["answer_truncated", "empty_answer", "repeated_call"].map((kind) =>
      issue(kind as ProblemKind, "runs"),
    ),
  ];
  const occurrences = issues.map((one) => seen(one.id, 50));
  // A failed call on the way does not take the place of what ended the task.
  const failedCalls = [failedCall("a", 50)];
  const listed = [...issues, issue("error_group", "a|boom", "a")];
  const mainOf = (reason: string) =>
    match(
      [task({ taskId: "t1", reason, cause: reason })],
      listed,
      { occurrences, failedCalls },
      new Map([["t1", "missing_ability:abc"]]),
    ).get("t1")?.main;
  assert.deepEqual(Object.fromEntries(FUSION_CAUSES.map((cause) => [cause, mainOf(cause)])), {
    no_answer: "run_no_answer:runs",
    answer_cut: "answer_truncated:runs",
    hidden_error: "hidden_error:runs",
    tool_pending: "tool_pending:runs",
    claimed_without_action: null,
    looped_out: "repeated_call:runs",
    time_limit_cut: "time_limit_cut:runs",
    empty_answer: "empty_answer:runs",
    could_not_do: "missing_ability:abc",
    abandoned: null,
  });
  assert.equal(mainOf("wrong_action"), null);
  assert.deepEqual(Object.keys(CAUSE_ISSUES).sort(), [...FUSION_CAUSES].sort());
});

test("a refused task whose ability is not listed has no main issue", () => {
  const got = match([task({ taskId: "t1", reason: "could_not_do" })], [], {});
  assert.deepEqual(got.get("t1"), { main: null, also: [], why: "no_failed_call" });
});

test("the shares of every issue and of no issue add up to all failed and all slowed-down tasks", () => {
  const friction = { result: "completed_after_friction", reason: "recovered_call" } as const;
  const tasks = [
    task({ taskId: "f1", sessionId: "a", endedAt: at(100) }),
    task({ taskId: "f2", sessionId: "b", endedAt: at(200) }),
    task({ taskId: "f3", sessionId: "c", reason: "wrong_action" }),
    task({ taskId: "r1", sessionId: "a", ...friction }),
    task({ taskId: "r2", sessionId: "c", ...friction, reason: "corrected" }),
    task({ taskId: "ok", sessionId: "b", result: "completed", reason: null }),
    task({ taskId: "u", sessionId: "b", result: "unknown", reason: null }),
  ];
  const matched = match(tasks, [issue("error_group", "a|boom", "a")], {
    failedCalls: [failedCall("a", 50, "a"), failedCall("a", 50, "b"), failedCall("a", 50, "c")],
  });
  const counts = countTaskIssues(tasks, matched);
  assert.deepEqual([counts.failed, counts.slowed], [3, 2]);
  const own = counts.issues.get("error_group:a|boom");
  assert.deepEqual(own?.failed, ["f2", "f1"]);
  assert.deepEqual(own?.slowed, ["r1"]);
  // In a wrong action, a correction and a clean task; the unknown one is not counted.
  assert.equal(own?.also, 3);
  assert.deepEqual([counts.none.failed, counts.none.slowed], [1, 1]);
  const sum = (key: "failedShare" | "slowedShare") =>
    [...counts.issues.values()].reduce((total, one) => total + one[key], counts.none[key]);
  assert.ok(Math.abs(sum("failedShare") - 1) < 1e-9);
  assert.ok(Math.abs(sum("slowedShare") - 1) < 1e-9);
});

test("an error with no reason in its text stands in only where no listed issue tells the failed call", () => {
  const boom = issue("error_group", "track|boom", "track");
  const failedCalls = [failedCall("track", 90)];
  const seenIn = [seen("retry_while_failing:track|boom", 80, 90)];
  const main = (issues: ListedIssue[], unlisted: ListedIssue[]) =>
    match(
      [task({ taskId: "t1" })],
      issues,
      { failedCalls, occurrences: seenIn },
      new Map(),
      unlisted,
    ).get("t1")?.main;
  assert.equal(main([], []), null);
  assert.equal(main([], [boom]), boom.id);
  assert.equal(
    main([issue("never_works", "track")], [boom]),
    "never_works:track",
    "a listed issue keeps its tasks",
  );
  assert.equal(
    main([issue("retry_while_failing", "track|boom", "track")], [boom]),
    "retry_while_failing:track|boom",
  );
});

test("an error is proven by tasks in enough sessions, not by many tasks of one", () => {
  const boom = issue("error_group", "track|boom", "track");
  const rare = issue("error_group", "rare|boom", "rare");
  const tasks = Array.from({ length: 5 }, (_, n) => [
    task({ taskId: `a${n}`, sessionId: `s${n}` }),
    task({ taskId: `b${n}`, sessionId: "one" }),
  ]).flat();
  const matched = new Map(
    tasks.map(({ taskId }) => [
      taskId,
      { main: taskId.startsWith("a") ? boom.id : rare.id, also: [] },
    ]),
  );
  assert.deepEqual(provenByTasks([boom, rare], tasks, matched, 5), [boom]);
});

test("a hurt task with no issue says why; a completed one says nothing", () => {
  const failedCalls = [
    ...Array.from({ length: 5 }, (_, n) => failedCall("track", 90, `s${n + 1}`)),
    failedCall("rare", 90, "r1"),
  ];
  const got = match(
    [
      task({ taskId: "common" }),
      task({ taskId: "rare", sessionId: "r1" }),
      task({ taskId: "corrected", sessionId: "x", reason: "wrong_action", cause: null }),
      task({ taskId: "fine", sessionId: "x", result: "completed", reason: null, cause: null }),
    ],
    [],
    { failedCalls },
  );
  assert.equal(got.get("common")?.why, "not_listed");
  assert.equal(got.get("rare")?.why, "few_sessions");
  assert.equal(got.get("corrected")?.why, "no_failed_call");
  assert.equal(got.get("fine"), undefined);
});
