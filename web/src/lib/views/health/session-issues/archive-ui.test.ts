import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { FixesPage } from "@/components/console/fixes/FixesPage";
import { OneIssueList } from "@/components/console/health/focused/OneIssueList";
import { SessionIssuesView } from "@/components/console/session-issues/SessionIssuesView";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import type { ArchivedFix } from "@/lib/views/fixes/archived";
import { buildFixes } from "@/lib/views/fixes/build";
import { fixesInput, issue } from "@/lib/views/fixes/test-fixtures";
import { render } from "@/lib/views/tasks/test-support";
import type { ArchivedHealthIssue } from "./archived";
import { buildOneIssueList, oneListPareto, paretoSentence } from "./one-list";
import { buildProblemsPage, type IssueRow } from "./page-model";
import { DEFAULT_PROBLEMS_QUERY } from "./paths";

/**
 * Archive in the issue list, the Panel and Fixes (`sessionIssues`, RC-2065), over the demo's
 * reading: with the switch on an archived issue leaves the list and the Pareto, which says how
 * many are archived, and is under "Archived (N)"; put back returns it to its place; with the switch
 * off nothing of archiving is in the markup.
 */

const attributeValues = (html: string, name: string): string[] =>
  [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((match) => match[1]!);

const PROJECT = "22222222-2222-4222-8222-222222222222";
const DAY = 86_400_000;
const ANCHOR = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR).toISOString();
const demo = buildProblemsDemo({ anchorMs: ANCHOR });
const analysis = analyzeProblems(problemsDemoRows(demo.events), {
  thresholds: { ...resolveProblemThresholds({}), minIssueSessions: 1 },
  windowMs: PROBLEMS_DEMO_DAYS * DAY,
});
const base = { projectId: PROJECT, query: DEFAULT_PROBLEMS_QUERY, analysis };
const off = buildProblemsPage(base);
const rowsOf = (page: typeof off): readonly IssueRow[] =>
  page.state === "ready" ? page.list.rows : [];
const first = rowsOf(off)[0]!;
const ARCHIVED_AT = "2026-11-08T10:00:00.000Z";
const on = buildProblemsPage({ ...base, archived: new Map([[first.id, ARCHIVED_AT]]) });
const nothingArchived = buildProblemsPage({ ...base, archived: new Map() });
const HEALTH_ISSUES = [
  issue({
    id: "h-magnet",
    kind: "magnet",
    toolIds: ["catalog_tool"],
    title: "One tool picked too often",
  }),
];
const ARCHIVED_HEALTH: ArchivedHealthIssue[] = [
  {
    id: "health:h-old",
    signalId: "33333333-3333-4333-8333-333333333333",
    title: "Calls that stall",
    subject: "tool:slow_tool",
    archivedAt: ARCHIVED_AT,
  },
];

const ARCHIVE_WORDS = /Archive|Unarchive/;

test("with the switch off, nothing of archiving is in either page's list", () => {
  const model = buildOneIssueList(off, HEALTH_ISSUES, null);
  for (const html of [
    render(createElement(OneIssueList, { model, now: NOW })),
    render(
      createElement(SessionIssuesView, {
        model: off,
        windows: [],
        now: NOW,
        oneList: true,
        health: model.health,
      }),
    ),
  ]) {
    assert.doesNotMatch(html, ARCHIVE_WORDS);
    assert.deepEqual(attributeValues(html, "data-archived-list"), []);
  }
});

test("an archived issue leaves the list and the Pareto; the sentence says how many are archived; it is under Archived (N)", () => {
  assert.ok(!rowsOf(on).some((row) => row.id === first.id));
  assert.equal(rowsOf(on).length, rowsOf(off).length - 1);
  assert.deepEqual(
    on.archived?.map((row) => [row.id, row.archivedAt]),
    [[first.id, ARCHIVED_AT]],
  );
  assert.equal(on.counts.issues, off.counts.issues - 1);
  // The waste's shares are those of what is listed.
  const shares = on.list.rows.reduce((sum, row) => sum + (row.waste?.share ?? 0), 0);
  assert.ok(shares === 0 || Math.abs(shares - 1) < 1e-9);

  const model = buildOneIssueList(on, HEALTH_ISSUES, null, ARCHIVED_HEALTH);
  assert.ok(!model.rows.some((row) => row.id === first.id));
  const sentence = paretoSentence(oneListPareto(model.rows), 2);
  assert.match(sentence ?? "", /2 issues archived are left out\.$/);
  assert.equal(
    paretoSentence(oneListPareto(model.rows)),
    sentence?.replace(/ 2 issues archived are left out\.$/, ""),
  );

  for (const html of [
    render(createElement(OneIssueList, { model, now: NOW })),
    render(
      createElement(SessionIssuesView, {
        model: on,
        windows: [],
        now: NOW,
        oneList: true,
        health: model.health,
        archivedHealth: ARCHIVED_HEALTH,
      }),
    ),
  ]) {
    assert.match(html, /Archived \(2\)/);
    assert.match(html, /2 issues archived are left out\./);
    assert.deepEqual(
      attributeValues(html, "data-archived-item").sort(),
      [first.id, "health:h-old"].sort(),
    );
    assert.equal((html.match(/>Unarchive</g) ?? []).length, 2);
    // Every listed row can be archived from the list.
    assert.equal(
      attributeValues(html, "data-issue-archive").length,
      attributeValues(html, "data-issue-row").length +
        attributeValues(html, "data-health-issue-row").length,
    );
    // The slow-by-design line is folded into Archived.
    assert.doesNotMatch(html, /Show again/);
  }
});

test("put back returns an issue to its group and its rank", () => {
  // Nothing archived: the list is the one the switch off reads, in the same order.
  assert.deepEqual(
    rowsOf(nothingArchived).map((row) => row.id),
    rowsOf(off).map((row) => row.id),
  );
  assert.deepEqual(nothingArchived.archived, []);
  assert.deepEqual(nothingArchived.focus, off.focus);
  // With it archived, the others keep their order.
  assert.deepEqual(
    rowsOf(on).map((row) => row.id),
    rowsOf(off)
      .map((row) => row.id)
      .filter((id) => id !== first.id),
  );
  assert.equal(on.archived?.[0]?.group, first.group);
});

test("Fixes: Archived (N) lists each kind with Put back; with the switch off nothing of archiving shows", () => {
  const model = buildFixes(fixesInput());
  const archived: ArchivedFix[] = [
    {
      id: "session:a",
      kind: "session_fix",
      ref: { kind: "session_fix", issueIds: ["44444444-4444-4444-8444-444444444444"] },
      title: "Make get_order say what is missing",
      label: "Error message",
      archivedAt: ARCHIVED_AT,
    },
    {
      id: "craft:b",
      kind: "drafted_fix",
      ref: { kind: "drafted_fix", proposalId: "55555555-5555-4555-8555-555555555555" },
      title: "Merge two tools: a, b",
      label: "Drafted change",
      archivedAt: ARCHIVED_AT,
    },
    {
      id: "rewrite:c",
      kind: "rewrite",
      ref: { kind: "rewrite", proposalId: "66666666-6666-4666-8666-666666666666" },
      title: "Rewrite the description of search",
      label: "Description rewrite",
      archivedAt: null,
    },
  ];
  const page = (list: ArchivedFix[] | null) =>
    render(createElement(FixesPage, { projectId: "p1", model, now: NOW, archived: list }), {
      pathname: "/project/p1/improvement/fixes",
    });
  const offHtml = page(null);
  assert.doesNotMatch(offHtml, ARCHIVE_WORDS);
  const onHtml = page(archived);
  assert.match(onHtml, /Archived \(3\)/);
  assert.deepEqual(attributeValues(onHtml, "data-archived-item"), [
    "session:a",
    "craft:b",
    "rewrite:c",
  ]);
  assert.equal((onHtml.match(/>Unarchive</g) ?? []).length, 3);
  // Nothing archived: no list at all.
  assert.doesNotMatch(page([]), /Archived \(/);
});
