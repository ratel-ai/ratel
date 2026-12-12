import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { archivedIssueItems } from "@/components/console/session-issues/ArchivedIssues";
import { ReadIssues } from "@/components/console/session-issues/ReadIssues";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import { archivedCount } from "../session-issues/one-list";
import { MODEL_READ_KIND, READ_QUESTIONS, type ReadIssueRow } from "./read-questions";

/** A question read by a model in the list (RC-2069): its words, its sessions, archive, and "Archived (N)". */

const PROJECT = "22222222-2222-4222-8222-222222222222";
const question = READ_QUESTIONS[1]!;
const ROW: ReadIssueRow = {
  id: `${MODEL_READ_KIND}:${question.id}`,
  kind: MODEL_READ_KIND,
  subjectKey: question.id,
  statement: question.statement,
  group: question.group,
  yes: 7,
  asked: 40,
  sessionIds: ["ses-a", "ses-b"],
  lastSeenAt: "2026-12-09T10:00:00.000Z",
  archivedAt: null,
};

const html = (archive: boolean) =>
  render(createElement(ReadIssues, { projectId: PROJECT, rows: [ROW], days: 7, archive }), {
    pathname: `/project/${PROJECT}/health/session-issues`,
  });

test("the row says who read it and in how many runs, is not counted in calls, and opens its sessions", () => {
  const text = visibleText(html(true));
  assert.match(text, /read by a model in 7 of 40 runs/);
  assert.match(text, /Not counted in calls/);
  assert.match(text, /Hypothesis/);
  assert.match(text, /Agent confusion/);
  assert.ok(
    text.includes(question.statement.replace(/'/g, "&#x27;")) || text.includes(question.statement),
  );
  for (const id of ROW.sessionIds)
    assert.ok(
      html(true).includes(
        `/health/session-issues/sessions/${id}?issue=${encodeURIComponent(ROW.id)}`,
      ),
      id,
    );
  assert.match(html(true), /data-read-archive/);
  assert.doesNotMatch(html(false), /data-read-archive/);
  assert.equal(
    render(createElement(ReadIssues, { projectId: PROJECT, rows: [], days: 7, archive: true })),
    "",
  );
});

test("an archived row is under Archived, with its ref for Put back, and counted", () => {
  const archived = {
    session: [],
    health: [],
    reads: [{ ...ROW, archivedAt: "2026-12-10T00:00:00.000Z" }],
  };
  const [item] = archivedIssueItems(archived);
  assert.deepEqual(item?.ref, {
    kind: "session_issue",
    issueKind: MODEL_READ_KIND,
    subjectKey: question.id,
  });
  assert.equal(item?.title, question.statement);
  assert.equal(archivedCount(archived), 1);
});
