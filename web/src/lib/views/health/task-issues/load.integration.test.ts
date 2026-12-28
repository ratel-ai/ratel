import assert from "node:assert/strict";
import { test } from "node:test";
import type { IssueRow } from "@/lib/views/health/session-issues/page-model";
import {
  NOW,
  PROJECT_ID,
  seededTaskEconomics,
} from "@/lib/views/health/task-economics/test-support";
import { rateText } from "./gain";
import { loadTaskIssues } from "./load";
import { issueTitles, taskIssuesView } from "./view";

/** The stored tasks of a migrated database matched to a list read over the same window. */

test("every failed and slowed-down task is counted once: under its issue, or under none", async () => {
  const { client, db } = await seededTaskEconomics();
  const stored = await client.query<{ session: string; ended: string; reason: string | null }>(
    `select session_id as session, ended_at as ended, reason from trace_task_outcomes
      where project_id = $1 and result = 'not_completed'`,
    [PROJECT_ID],
  );
  const failedOnCall = stored.rows.filter((row) => row.reason === "failed_call");
  assert.ok(failedOnCall.length > 0, "the fixture has tasks that ended on a failed call");
  const issue = {
    id: "error_group:tool|boom",
    kind: "error_group",
    subjectKey: "tool|boom",
    toolIds: ["tool"],
    group: "errors",
    sessions: failedOnCall.length,
    metrics: {},
  } as unknown as IssueRow;
  const request = {
    projectId: PROJECT_ID,
    windowDays: 7,
    mayRead: true,
    now: NOW,
    db: db as never,
  } as const;
  const whereabouts = {
    occurrences: [],
    failedCalls: failedOnCall.map((row) => ({
      sessionId: row.session,
      at: new Date(row.ended).getTime(),
      toolId: "tool",
      errorGroup: "tool|boom",
    })),
  };
  const report = await loadTaskIssues({
    ...request,
    withExamples: true,
    page: { list: { view: "issues", rows: [issue] }, capped: null, whereabouts },
  });
  assert.equal(report.partial, false);
  assert.equal(report.counts.failed, stored.rows.length);
  const view = taskIssuesView(report, {}, { [issue.id]: {} });
  assert.deepEqual(
    view.rows.map((row) => [row.id, row.failed]),
    [["error_group:tool|boom", failedOnCall.length]],
  );
  // The estimate is the one the stored rows give, and the tasks are listed for the panel.
  const own = view.rows[0];
  const all = await client.query<{ result: string; cost: number; priced: boolean; own: boolean }>(
    `select result, cost_usd::float8 as cost, coalesce(priced, false) as priced,
            coalesce(reason = 'failed_call', false) as own
       from trace_task_outcomes where project_id = $1 and result <> 'unknown'`,
    [PROJECT_ID],
  );
  const good = all.rows.filter((row) => row.result !== "not_completed" || row.own);
  assert.equal(rateText(own?.gain?.completion?.to ?? 0), rateText(good.length / all.rows.length));
  assert.equal(own?.tasks.failed.length, failedOnCall.length);
  assert.ok(own?.tasks.failed.every((task) => task.traceHref.endsWith(task.turnIds.at(-1)!)));
  assert.equal(view.none.failed, stored.rows.length - failedOnCall.length);

  // Two errors of one tool with one name say their message, and only to a reader of captured text.
  const twin = (key: string) =>
    ({ ...issue, id: `error_group:${key}`, error: { template: `message ${key}` } }) as IssueRow;
  const named = { ...report, issues: [twin("a"), twin("b")] };
  const names = [...issueTitles(named).values()];
  assert.match(names[0] ?? "", /: message a$/);
  assert.match(names[1] ?? "", /: message b$/);
  assert.doesNotMatch([...issueTitles({ ...named, mayRead: false }).values()].join(), /message/);

  // An issue that is not listed is never named, and a capped read says its numbers are partial.
  const hidden = await loadTaskIssues({
    ...request,
    page: {
      list: { view: "issues", rows: [] },
      capped: { rowLimit: 1, since: 0 },
      whereabouts,
    },
  });
  assert.ok([...hidden.matched.values()].every((one) => one.main === null && !one.also.length));
  assert.equal(hidden.partial, true);

  // An error the list left out is listed only once it hurt tasks in enough sessions.
  const sessions = new Set(failedOnCall.map((row) => row.session)).size;
  const left = await loadTaskIssues({
    ...request,
    page: { list: { view: "issues", rows: [] }, capped: null, whereabouts, unlisted: [issue] },
  });
  const proven = sessions >= 5;
  assert.deepEqual(
    left.issues.map(({ id }) => id),
    proven ? [issue.id] : [],
  );
  assert.equal(left.counts.none.failed, stored.rows.length - (proven ? failedOnCall.length : 0));
  await client.close();
});
