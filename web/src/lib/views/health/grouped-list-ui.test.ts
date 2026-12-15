import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { IssueCategories } from "@/components/console/health/focused/IssueCategories";
import { groupedIssues } from "@/lib/views/health/grouped-issues";
import type { FoundIssueRow } from "@/lib/views/health/issue-judge/found-rows";
import {
  MODEL_READ_KIND,
  READ_QUESTIONS,
  type ReadIssueRow,
} from "@/lib/views/health/issue-judge/read-questions";
import type { IssueRow } from "@/lib/views/health/issue-rows";
import { render } from "@/lib/views/tasks/test-support";
import type { OneIssueListModel } from "./session-issues/one-list";

/**
 * Agent health's grouped Issues as drawn (`sessionIssues`): the rows the sentence names carry
 * "Fix first", Tidying is last and closed, and a list whose issues were all archived says so.
 */

const attributeValues = (html: string, name: string): string[] =>
  [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((match) => match[1]!);

const row = (key: string, kind: string, points: number, ownFix = false): IssueRow =>
  ({
    key,
    peek: `issue:${key}`,
    memberIds: [key],
    anchors: [`signal-${key}`],
    kind,
    title: key,
    tone: "fix_now",
    tools: { shown: [], more: 0, count: null },
    scope: null,
    task: null,
    figure: { display: "4", caption: "failed calls" },
    fixes: [],
    action: ownFix ? { kind: "fix", href: `/fixes?peek=${key}` } : { kind: "turns" },
    turns: 1,
    points,
  }) as unknown as IssueRow;

const list = (
  calls: Record<string, number>,
): Pick<OneIssueListModel, "page" | "health" | "fixLinks"> => ({
  page: {
    state: "ready",
    list: { view: "issues", rows: [] },
  } as unknown as OneIssueListModel["page"],
  health: {
    rows: Object.entries(calls).map(([signalId, count]) => ({
      id: `health:${signalId}`,
      signalId,
      calls: count,
    })) as unknown as NonNullable<OneIssueListModel["health"]>["rows"],
    matched: {},
  },
  fixLinks: {},
});

const draw = (
  rows: readonly IssueRow[],
  calls: Record<string, number>,
  archive: Parameters<typeof IssueCategories>[0]["archive"] = null,
  byModels: Parameters<typeof IssueCategories>[0]["byModels"] = null,
  withLead = false,
) => {
  const grouped = groupedIssues(rows, { pillars: [] }, list(calls));
  return {
    grouped,
    html: render(
      createElement(IssueCategories, {
        projectId: "p1",
        categories: grouped.categories,
        sentence: grouped.sentence,
        ...(withLead ? { lead: grouped.lead } : {}),
        fixFirst: grouped.fixFirst,
        withFix: grouped.withFix,
        notes: grouped.notes,
        complete: true,
        line: "3 issues.",
        windowLabel: null,
        examplesAllowed: true,
        lockedCount: 0,
        upgradeHref: null,
        dismissed: [],
        archive,
        byModels,
      }),
    ),
  };
};

test("the rows the sentence names carry Fix first; a chain never does, and Tidying starts closed", () => {
  const { grouped, html } = draw(
    [
      row("chain", "sequence_chain", 9),
      row("loop", "error_loop", 1, true),
      row("retry", "identical_retry", 1),
    ],
    { chain: 0, loop: 90, retry: 10 },
  );
  assert.equal(grouped.sentence, "1 issue causes 90% of the failed calls: loop. Fix it first.");
  assert.match(html, /data-one-list-pareto="">1 issue causes 90% of the failed calls: loop\./);
  assert.equal(attributeValues(html, "data-issue-fix-first").length, 1);
  // The badge sits in the loop's row, not the chain's.
  const loopRow = html.slice(html.indexOf('data-issue-row="loop"'));
  assert.ok(loopRow.indexOf("data-issue-fix-first") < loopRow.indexOf("data-issue-row=", 10));
  // Tidying is the last group, and its body is closed.
  const groups = attributeValues(html, "data-health-category");
  assert.equal(groups.at(-1), "tidying");
  const tidying = html.slice(html.indexOf('data-health-category="tidying"'));
  assert.match(tidying, /aria-expanded="false"/);
  assert.match(tidying, />Tidying</);
});

test("what a model read and what Ratel's agent found are listed under the groups, never 0 issues", () => {
  const question = READ_QUESTIONS[1]!;
  const read: ReadIssueRow = {
    id: `${MODEL_READ_KIND}:${question.id}`,
    kind: MODEL_READ_KIND,
    subjectKey: question.id,
    statement: question.statement,
    group: question.group,
    yes: 7,
    asked: 40,
    sessionIds: ["ses-a"],
    lastSeenAt: "2026-12-09T10:00:00.000Z",
    archivedAt: null,
  };
  const found: FoundIssueRow = {
    id: "agent_found:p1",
    kind: "agent_found",
    subjectKey: "p1",
    title: "AGENT-FOUND title",
    problem: "AGENT-FOUND problem",
    group: "repeated_work",
    yes: 7,
    asked: 40,
    sessionIds: ["ses-b"],
    lastSeenAt: "2026-12-09T10:00:00.000Z",
    archivedAt: null,
    finding: null,
  };
  const { html } = draw([], {}, null, { reads: [read], found: [found], days: 7 });
  assert.match(html, /data-read-issue=/);
  assert.match(html, /data-found-issue="p1"/);
  assert.doesNotMatch(html, /No issues in the latest reading/);
  // Off (left out), neither is drawn.
  assert.doesNotMatch(draw([], {}).html, /data-read-issues|data-found-issues/);
});

test("with every issue archived, the list says how many and lists them, never 0 issues", () => {
  const { html } = draw(
    [],
    {},
    {
      archived: {
        session: [],
        health: [
          {
            id: "health:a",
            signalId: "33333333-3333-4333-8333-333333333333",
            title: "Calls that stall",
            subject: "tool:slow_tool",
            archivedAt: "2026-12-10T16:35:35.000Z",
          },
        ],
      },
      now: "2026-12-11T12:00:00.000Z",
      count: 1,
    },
  );
  assert.doesNotMatch(html, /No issues in the latest reading/);
  assert.match(html, /Archived \(1\)/);
});

test("with the callout, the Pareto reads as what to do first over what the issues cause", () => {
  const { grouped, html } = draw(
    [row("loop", "error_loop", 1, true), row("retry", "identical_retry", 1)],
    { loop: 90, retry: 10 },
    null,
    null,
    true,
  );
  assert.ok(grouped.lead);
  assert.match(html, /data-pareto-lead=""><div role="note"/);
  assert.match(html, />Fix this issue first</);
  assert.match(html, /It causes 90% of the failed calls: loop\./);
  // The sentence is not drawn beside it.
  assert.doesNotMatch(html, /1 issue causes 90%/);
});

test("a named row without a fix of its own says Prioritize, and so does the callout", () => {
  const { grouped, html } = draw(
    [row("loop", "error_loop", 1, true), row("retry", "identical_retry", 1)],
    { loop: 50, retry: 50 },
    null,
    null,
    true,
  );
  assert.deepEqual(grouped.fixFirst, ["loop", "retry"]);
  assert.deepEqual(grouped.withFix, ["loop"]);
  assert.match(html, />Prioritize these 2 issues</);
  // The loop, with its own fix, is marked Fix first; the retry, without one, Prioritize.
  assert.equal(attributeValues(html, "data-issue-fix-first").length, 1);
  assert.equal(attributeValues(html, "data-issue-prioritize").length, 1);
  const retryRow = html.slice(html.indexOf('data-issue-row="retry"'));
  const next = retryRow.indexOf("data-issue-row=", 10);
  const badge = retryRow.indexOf("data-issue-prioritize");
  assert.ok(badge >= 0 && (next === -1 || badge < next));
  // Beside the title: right after it, before the rest of the issue's cell (the phone's status line).
  const title = retryRow.indexOf(">retry<");
  assert.ok(title >= 0 && title < badge && badge < retryRow.indexOf("md:hidden"));
  assert.match(html, />Prioritize</);
  // Each badge explains itself on hover: the Pareto, the row's own part, what next.
  const notes = attributeValues(html, "data-issue-first-note");
  assert.equal(notes.length, 2);
  assert.ok(notes.some((note) => /this one causes 50% of them\. Open its fix\.$/.test(note)));
  assert.ok(notes.some((note) => /It has no fix yet: start from its turns\.$/.test(note)));
});
