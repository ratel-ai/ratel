import assert from "node:assert/strict";
import { test } from "node:test";
import { archivedIssueItems } from "@/components/console/session-issues/ArchivedIssues";
import type { ArchivedHealthIssue } from "./archived";
import { archivedHealthGroups } from "./archived-groups";
import { archivedCount } from "./one-list";

/**
 * A row of Agent health stands for every issue of its kind; archiving it archives each one. Under
 * Archived it is one item again, counted once, and its Put back returns every one of them.
 */

const issue = (id: string, title: string, subject: string, at: string): ArchivedHealthIssue => ({
  id: `health:${id}`,
  signalId: id,
  title,
  subject,
  archivedAt: at,
});

const ARCHIVED = {
  session: [],
  health: [
    issue("a", "Retries after errors", "tool:refund", "2026-12-11T14:29:21.000Z"),
    issue("b", "Retries after errors", "tool:escalate", "2026-12-11T14:29:20.000Z"),
    issue("c", "Retries after errors", "tool:lookup", "2026-12-11T14:29:19.000Z"),
    issue("d", "Slow tool", "tool:export", "2026-12-10T09:00:00.000Z"),
  ],
};

test("one group per kind, in the order read", () => {
  assert.deepEqual(
    archivedHealthGroups(ARCHIVED.health).map((group) => group.map((one) => one.signalId)),
    [["a", "b", "c"], ["d"]],
  );
  assert.equal(archivedCount(ARCHIVED), 2);
});

test("a row archived whole is one item, and its Put back names every issue in it", () => {
  const [row, slow] = archivedIssueItems(ARCHIVED);
  assert.equal(row?.title, "Retries after errors · tool:refund and 2 more");
  assert.equal(row?.archivedAt, "2026-12-11T14:29:21.000Z");
  assert.deepEqual(
    row?.refs.map((ref) => (ref.kind === "health_issue" ? ref.signalId : null)),
    ["a", "b", "c"],
  );
  assert.equal(slow?.title, "Slow tool · tool:export");
  assert.deepEqual(slow?.refs, [{ kind: "health_issue", signalId: "d" }]);
});
