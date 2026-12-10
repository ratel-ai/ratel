import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { HealthPanelBody, IssuePanelBody } from "@/components/console/session-issues/PanelBody";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { PROBLEM_KINDS } from "@/lib/readings/trace-problems/types";
import { SIGNAL_KINDS } from "@/lib/readings/trace-signals/view";
import { issue } from "@/lib/views/fixes/test-fixtures";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import type { IssueFixLink } from "./fix-links";
import { buildProblemsPage, type IssueRow } from "./page-model";
import { DEFAULT_PROBLEMS_QUERY } from "./paths";
import { healthIssueRows, oneListGroup } from "./signal-rows";

/**
 * The Panel of the one list (`healthOneIssueList`): at most three blocks and 60 words before the
 * "Details" fold, for every kind of session issue and of Agent health issue; every block of the
 * old Panel inside the fold; a Hypothesis shows "To look at", with no cause and no fix above it.
 */

const PROJECT = "22222222-2222-4222-8222-222222222222";
const PAGE = `/project/${PROJECT}/health/session-issues`;
const DAY = 86_400_000;
const ANCHOR = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR).toISOString();

const demo = buildProblemsDemo({ anchorMs: ANCHOR });
const analysis = analyzeProblems(problemsDemoRows(demo.events), {
  thresholds: { ...resolveProblemThresholds({}), minIssueSessions: 1 },
  windowMs: PROBLEMS_DEMO_DAYS * DAY,
});
const page = buildProblemsPage({ projectId: PROJECT, query: DEFAULT_PROBLEMS_QUERY, analysis });
const listed: readonly IssueRow[] = page.state === "ready" ? page.list.rows : [];

/** One row of each kind: the demo's own where it has one, else its first row told as that kind. */
const SESSION_ROWS: IssueRow[] = PROBLEM_KINDS.map(
  (kind) => listed.find((row) => row.kind === kind) ?? { ...listed[0]!, kind, id: `${kind}:x` },
);

const FIX: IssueFixLink = {
  fixId: "f1",
  href: `/project/${PROJECT}/improvement/fixes?peek=session%3Af1`,
  title: "Send the account id the tool asks for",
  group: "descriptions",
  action: "Update description",
};

const HEALTH_ROWS = healthIssueRows(
  PROJECT,
  SIGNAL_KINDS.filter((kind) => oneListGroup(kind) !== null).map((kind, index) =>
    issue({
      id: `h-${index}`,
      kind,
      toolIds: index % 3 === 0 ? [] : [`tool_${index}`],
      claim: "This tool is picked in 41% of lists and used in 1% of them.",
    }),
  ),
  [],
  { oneList: true },
).rows;

const SHORT = { share: 0.12, fixFirst: true };

const sessionPanel = (row: IssueRow, fix: IssueFixLink | null = null, short = true) =>
  render(
    createElement(IssuePanelBody, {
      projectId: PROJECT,
      issue: row,
      days: 7,
      now: NOW,
      fix,
      ...(short ? { short: SHORT } : {}),
    }),
    { pathname: PAGE },
  );
const healthPanel = (
  row: (typeof HEALTH_ROWS)[number],
  fix: IssueFixLink | null = null,
  short = true,
) =>
  render(
    createElement(HealthPanelBody, {
      projectId: PROJECT,
      issue: row,
      fix,
      ...(short ? { short: SHORT } : {}),
    }),
    { pathname: PAGE },
  );

/** The markup before the "Details" fold, and the fold's own. */
function split(html: string): { top: string; details: string } {
  const start = html.indexOf("data-panel-top");
  const fold = html.indexOf("data-panel-details");
  assert.ok(start >= 0 && fold > start, "a top, then the fold");
  const before = html.slice(start, fold);
  // The fold's title is the last words before it.
  const top = before.slice(0, before.lastIndexOf(">Details<"));
  return { top, details: html.slice(fold) };
}

const words = (html: string) => visibleText(`<x ${html}`).trim().split(" ").filter(Boolean).length;
const headings = (html: string) => [...html.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map((m) => m[1]!);

test("every kind opens on at most 3 blocks and 60 words before the fold", () => {
  const panels = [
    ...SESSION_ROWS.flatMap((row) => [sessionPanel(row), sessionPanel(row, FIX)]),
    ...HEALTH_ROWS.flatMap((row) => [healthPanel(row), healthPanel(row, FIX)]),
  ];
  assert.equal(panels.length, 2 * (PROBLEM_KINDS.length + SIGNAL_KINDS.length - 3));
  for (const html of panels) {
    const { top } = split(html);
    const blocks = (top.match(/<section/g) ?? []).length;
    assert.ok(blocks <= 3, `${blocks} blocks: ${visibleText(top)}`);
    assert.deepEqual(headings(top).slice(0, 2), ["Problem", "Importance"]);
    assert.ok(words(top) <= 60, `${words(top)} words: ${visibleText(top)}`);
  }
});

test("every block of the old Panel is inside the Details fold", () => {
  for (const row of SESSION_ROWS) {
    for (const fix of [null, FIX]) {
      const before = headings(sessionPanel(row, fix, false));
      const { details } = split(sessionPanel(row, fix));
      assert.deepEqual(headings(details), before, row.kind);
    }
  }
  for (const row of HEALTH_ROWS) {
    const before = headings(healthPanel(row, FIX, false));
    assert.deepEqual(headings(split(healthPanel(row, FIX)).details), before, row.kind);
  }
});

test("the fix link and the copy button are above the fold, as the next step", () => {
  const supported = SESSION_ROWS.find((row) => row.tier !== "hypothesis")!;
  const withFix = split(sessionPanel(supported, FIX)).top;
  assert.match(withFix, /data-issue-fix="f1"/);
  assert.match(withFix, /Open the fix/);
  const noCause = { ...supported, tier: "supported" as const, cause: undefined };
  assert.match(
    split(sessionPanel(noCause)).top,
    /data-panel-next="copy"[\s\S]*Copy for your coding agent/,
  );
  assert.match(split(healthPanel(HEALTH_ROWS[1]!, FIX)).top, /data-issue-fix="f1"/);
});

test("a Hypothesis shows To look at, with no cause and no fix above the fold", () => {
  const withExamples = SESSION_ROWS.find((row) => row.examples.length > 0)!;
  const hypothesis: IssueRow = { ...withExamples, tier: "hypothesis" };
  const { top } = split(sessionPanel(hypothesis, FIX));
  assert.deepEqual(headings(top), ["Problem", "Importance", "To look at"]);
  assert.match(top, /See it in a trace/);
  assert.doesNotMatch(top, /data-issue-fix|data-issue-cause|data-panel-next="cause"/);
});

test("without the one list, the Panel is as before: no fold, no top", () => {
  for (const html of [
    sessionPanel(SESSION_ROWS[0]!, FIX, false),
    healthPanel(HEALTH_ROWS[0]!, null, false),
  ]) {
    assert.doesNotMatch(html, /data-panel-short|data-panel-top|data-panel-details/);
  }
});

test("an Agent health issue's Panel says its If fixed points in the Importance line, and again in Details", () => {
  const row = HEALTH_ROWS[1]!;
  const html = render(
    createElement(HealthPanelBody, {
      projectId: PROJECT,
      issue: row,
      fix: FIX,
      short: { ...SHORT, points: 2 },
    }),
    { pathname: PAGE },
  );
  const { top, details } = split(html);
  assert.match(top, /data-panel-importance="">[^<]*If fixed \+2 pts · Fix first/);
  assert.ok(words(top) <= 60, `${words(top)} words`);
  assert.ok((top.match(/<section/g) ?? []).length <= 3);
  assert.match(details, /data-panel-points="2"/);
});
