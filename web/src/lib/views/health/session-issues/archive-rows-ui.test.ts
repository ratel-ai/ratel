import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { FixesPage } from "@/components/console/fixes/FixesPage";
import { IssueCategories } from "@/components/console/health/focused/IssueCategories";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { buildFixes } from "@/lib/views/fixes/build";
import { fixesInput } from "@/lib/views/fixes/test-fixtures";
import { groupedIssues } from "@/lib/views/health/grouped-issues";
import type { IssueRow } from "@/lib/views/health/issue-rows";
import { render } from "@/lib/views/tasks/test-support";
import type { ArchivedIssues } from "./one-list";
import { buildProblemsPage } from "./page-model";
import { DEFAULT_PROBLEMS_QUERY } from "./paths";

/**
 * Archive on the main lists (`sessionIssues`): each row of Agent health's grouped Issues, its own
 * issues and the session issues with a fix, has the archive box, and so has each Fixes row that
 * can be archived, beside its action. With the switch off, none of it is in the markup.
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
const page = buildProblemsPage({ projectId: PROJECT, query: DEFAULT_PROBLEMS_QUERY, analysis });
const first = page.state === "ready" ? page.list.rows[0]! : null;

const healthRow = (key: string, kind: string): IssueRow =>
  ({
    key,
    peek: `issue:${key}`,
    memberIds: [key, `${key}-b`],
    anchors: [`signal-${key}`],
    kind,
    title: key,
    tone: "fix_now",
    tools: { shown: [], more: 0, count: null },
    scope: null,
    task: null,
    figure: { display: "4", caption: "failed calls" },
    fixes: [],
    action: { kind: "turns" },
    turns: 1,
  }) as unknown as IssueRow;

const grouped = groupedIssues([healthRow("loop", "error_loop")], null, {
  page,
  health: null,
  fixLinks: first
    ? {
        [first.id]: {
          fixId: "f1",
          href: `/project/${PROJECT}/improvement/fixes?fix=f1`,
          title: "Raise the time limit",
          group: "reliability",
          action: "Fix",
        } as never,
      }
    : {},
});
const NOTHING_ARCHIVED: ArchivedIssues = { session: [], health: [] };

const issues = (archive: boolean) =>
  render(
    createElement(IssueCategories, {
      projectId: PROJECT,
      categories: grouped.categories,
      complete: true,
      line: "2 issues.",
      windowLabel: null,
      examplesAllowed: true,
      lockedCount: 0,
      upgradeHref: null,
      dismissed: [],
      archive: archive ? { archived: NOTHING_ARCHIVED, now: NOW, count: 0 } : null,
    }),
  );

test("Agent health: each issue row and each session issue with a fix has the archive box", () => {
  assert.ok(first, "the demo reads at least one session issue");
  const html = issues(true);
  const healthRows = attributeValues(html, "data-issue-row");
  const sessionRows = attributeValues(html, "data-session-fix-row");
  assert.deepEqual(healthRows, ["loop"]);
  assert.deepEqual(sessionRows, [first!.id]);
  assert.equal(attributeValues(html, "data-issue-archive").length, healthRows.length);
  assert.equal(attributeValues(html, "data-session-fix-archive").length, sessionRows.length);
  assert.match(html, /aria-label="Archive"/);
});

test("Agent health: with the switch off, no archive box and no Archived list", () => {
  const html = issues(false);
  assert.equal(attributeValues(html, "data-issue-row").length, 1);
  assert.doesNotMatch(html, /Archive|Unarchive/);
});

test("Fixes: an archivable row has the archive box beside its action; off, the rows are as before", () => {
  const model = buildFixes(fixesInput());
  const fixes = (archived: [] | null) =>
    render(createElement(FixesPage, { projectId: "p1", model, now: NOW, archived }), {
      pathname: "/project/p1/improvement/fixes",
    });
  const on = fixes([]);
  const boxes = attributeValues(on, "data-fix-row-archive");
  assert.ok(boxes.length > 0, "the fixture has rows that can be archived");
  // The box shares the cell of the row's action ("Copy prompt"), after it.
  const cells = on.split("<td").filter((cell) => cell.includes("data-fix-row-archive"));
  assert.equal(cells.length, boxes.length);
  for (const cell of cells) {
    const box = cell.indexOf("data-fix-row-archive");
    assert.ok(/<(button|a)\b/.test(cell.slice(0, box).replace(/<button[^>]*$/, "")), cell);
  }
  assert.doesNotMatch(fixes(null), /data-fix-row-archive/);
});
