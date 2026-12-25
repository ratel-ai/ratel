import assert from "node:assert/strict";
import { test } from "node:test";
import { fixFirst } from "./fix-first";
import { type TasksOf, taskIssuesReportOf } from "./test-support";

/** The `fixFirst` message in MCP: what to fix first, and what it can gain. */

const failed = (issue: string | null, count: number, costUsd = 0.03): TasksOf => ({
  issue,
  result: "not_completed",
  count,
  costUsd,
});
const good = (count: number): TasksOf => ({
  issue: null,
  result: "completed",
  count,
  costUsd: 0.02,
});
const messageOf = (...groups: TasksOf[]) => fixFirst(taskIssuesReportOf(groups));

test("the fewest issues that cover 80% of the failed tasks, their gain read over all their tasks", () => {
  const message = messageOf(
    good(80),
    failed("error_group:b|x", 6),
    failed("missing_ability:rentals", 10),
    failed("error_group:c|x", 3),
    failed(null, 1),
  );
  assert.ok(message);
  assert.deepEqual(
    message.issues.map(({ id, failed: count }) => [id, count]),
    [
      ["missing_ability:rentals", 10],
      ["error_group:b|x", 6],
    ],
  );
  assert.equal(message.reached, true);
  assert.equal(message.covered / message.failed, 16 / 20);
  assert.equal(message.gain?.completion?.to, 96 / 100);
  // (80 good + 16 fixed at the usual $0.02, and 4 still failed at $0.03) over 96 successes.
  assert.ok(Math.abs((message.gain?.cost?.to ?? 0) - (96 * 0.02 + 4 * 0.03) / 96) < 1e-12);
  assert.equal(
    message.text,
    "Fix 2 problems to solve 80% of failed tasks. Task completion up to 96% (from 80%), cost per successful task up to 22.7% lower ($0.0275 to $0.0213).",
  );
  assert.match(message.issues[0]?.href ?? "", /health\?days=30&peek=missing_ability%3Arentals$/);
});

test("80% is not reached: the message says the share they do cover, never rounded up to 80%", () => {
  const many = messageOf(
    good(10),
    ...["a", "b", "c", "d", "e", "f"].map((id) => failed(`error_group:${id}|x`, 5)),
    failed(null, 10),
  );
  assert.equal(many?.issues.length, 5);
  assert.equal(many?.reached, false);
  assert.match(many?.text ?? "", /^The 5 biggest problems cover 62% of failed tasks\. Task/);
  assert.match(
    messageOf(good(10), failed("error_group:a|x", 799), failed(null, 201))?.text ?? "",
    /^The biggest problem covers 79% of failed tasks\./,
  );
});

test("one issue", () => {
  assert.match(
    messageOf(good(10), failed("error_group:a|x", 9), failed(null, 1))?.text ?? "",
    /^Fix 1 problem to solve 90% of failed tasks\. Task completion up to 95% \(from 50%\)/,
  );
  // Few failed tasks: still an estimate.
  assert.match(
    messageOf(good(10), failed("error_group:a|x", 2))?.text ?? "",
    /^Fix 1 problem to solve 100% of failed tasks\. Task completion up to 100% \(from 83\.3%\)/,
  );
});

test("no failed task, or none with an issue: no message", () => {
  const friction: TasksOf = {
    issue: "error_group:a|x",
    result: "completed_after_friction",
    count: 9,
  };
  assert.equal(messageOf(good(10), friction), null);
  assert.equal(messageOf(good(10), friction, failed(null, 9)), null);
});
