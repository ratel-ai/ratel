import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { OneIssueList } from "@/components/console/health/focused/OneIssueList";
import { SessionIssuesView } from "@/components/console/session-issues/SessionIssuesView";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { issue } from "@/lib/views/fixes/test-fixtures";
import { render } from "@/lib/views/tasks/test-support";
import { buildOneIssueList } from "./one-list";
import { buildProblemsPage } from "./page-model";
import { DEFAULT_PROBLEMS_QUERY } from "./paths";

/**
 * The one issue list (`healthOneIssueList`) on both pages, over the demo's reading and a few of
 * Agent health's own issues: each in it once, the three kinds that stay out never, and
 * `?peek=<id>` opens the Panel on a session issue and on one of Agent health's.
 */

/** The values one attribute takes in the markup, in order. */
const attributeValues = (html: string, name: string): string[] =>
  [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((match) => match[1]!);

/** The count a sentence names: the number of Fix first rows it asks for. */
function sentenceCount(line: string): number {
  if (/^None of|^This issue is not counted/.test(line)) return 0;
  const of = /^Of the \d+ issues counted in calls, (\d+) /.exec(line);
  if (of) return Number(of[1]);
  if (/^Only 1 issue|^1 issue causes all/.test(line)) return 1;
  return Number(/^(?:These )?(\d+)/.exec(line)?.[1]);
}

const PROJECT = "22222222-2222-4222-8222-222222222222";
const PAGE = `/project/${PROJECT}/health/session-issues`;
const HEALTH = `/project/${PROJECT}/health`;
const DAY = 86_400_000;
const ANCHOR = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR).toISOString();

const demo = buildProblemsDemo({ anchorMs: ANCHOR });
const analysis = analyzeProblems(problemsDemoRows(demo.events), {
  thresholds: { ...resolveProblemThresholds({}), minIssueSessions: 1 },
  windowMs: PROBLEMS_DEMO_DAYS * DAY,
});
const page = buildProblemsPage({ projectId: PROJECT, query: DEFAULT_PROBLEMS_QUERY, analysis });

const ISSUES = [
  issue({ id: "h-release", kind: "release_failing", title: "A release keeps failing" }),
  issue({
    id: "h-magnet",
    kind: "magnet",
    toolIds: ["catalog_tool"],
    title: "One tool picked too often",
  }),
  issue({
    id: "h-stalled",
    kind: "stalled_calls",
    toolIds: ["slow_tool"],
    title: "Calls that stall",
  }),
  issue({ id: "h-gap", kind: "telemetry_gap", title: "Traces missing" }),
  issue({ id: "h-frag", kind: "fragmented_intents", title: "Asks split up" }),
  issue({ id: "h-two", kind: "cooccurring_intents", title: "Two asks in a turn" }),
];
const model = buildOneIssueList(page, ISSUES, null);

const sessionPage = (search = "") =>
  render(
    createElement(SessionIssuesView, {
      model: page,
      windows: [],
      now: NOW,
      health: model.health,
      oneList: true,
    }),
    { pathname: PAGE, search },
  );
const healthPage = (search = "") =>
  render(createElement(OneIssueList, { model, now: NOW }), { pathname: HEALTH, search });

test("both pages list every session issue and each placed Agent health issue once, the three that stay out never", () => {
  const sessionIds = page.state === "ready" ? page.list.rows.map((row) => row.kind) : [];
  for (const html of [sessionPage(), healthPage()]) {
    assert.deepEqual(attributeValues(html, "data-health-issue-row").sort(), [
      "magnet",
      "release_failing",
      "stalled_calls",
    ]);
    assert.deepEqual(attributeValues(html, "data-issue-row").sort(), [...sessionIds].sort());
    for (const out of ["Traces missing", "Asks split up", "Two asks in a turn"])
      assert.doesNotMatch(html, new RegExp(out));
    // The rows say their group; Agent health's two new kinds sit under Errors and Latency.
    assert.ok(attributeValues(html, "data-issue-group-badge").includes("errors"));
    assert.ok(attributeValues(html, "data-issue-group-badge").includes("latency"));
  }
  // The full page lists Agent health's issues without `?health=1`, and no line offers to.
  assert.doesNotMatch(sessionPage(), /data-health-more/);
});

/** The row `?peek` selected: the one the Panel is open on (the Panel itself renders in a portal). */
const selectedRow = (html: string): string =>
  /<tr[^>]*data-selected="true"[^>]*>[\s\S]*?<\/tr>/.exec(html)?.[0] ?? "";

test("?peek=<id> opens the Panel on a session issue and on one of Agent health's, from both pages", () => {
  const first = page.state === "ready" ? page.list.rows[0]! : null;
  assert.ok(first);
  for (const open of [sessionPage, healthPage]) {
    assert.equal(selectedRow(open()), "");
    const health = selectedRow(open(`peek=${encodeURIComponent("health:h-magnet")}`));
    assert.deepEqual(attributeValues(health, "data-health-issue-row"), ["magnet"]);
    const session = selectedRow(open(`peek=${encodeURIComponent(first.id)}`));
    assert.deepEqual(attributeValues(session, "data-issue-row"), [first.kind]);
  }
});

test("one line above the list says the Pareto; its count is the Fix first badges; no chart on either page", () => {
  for (const html of [sessionPage(), healthPage()]) {
    const line = /data-one-list-pareto="">([^<]*)</.exec(html)?.[1] ?? "";
    assert.ok(line.length > 0, "a sentence above the list");
    const count = sentenceCount(line);
    assert.equal(attributeValues(html, "data-issue-fix-first").length, count);
    // The line comes before the list.
    assert.ok(html.indexOf("data-one-list-pareto") < html.indexOf("<table"));
    assert.doesNotMatch(html, /data-pareto-chart|<svg[^>]*role="img"/);
    assert.match(html, /Share of calls/);
  }
});

test("the title has a line of its own on a narrow screen: the chips wrap under it, never beside it in a row that shrinks", () => {
  for (const html of [sessionPage(), healthPage()]) {
    const cells = [
      ...html.matchAll(/<span class="([^"]*)" data-issue-cell="stacked"[^>]*>([\s\S]*?)<\/td>/g),
    ];
    assert.ok(cells.length > 0);
    let both = 0;
    for (const [, classes, inner] of cells) {
      const base = classes!.split(" ").filter((name) => !name.includes(":"));
      // Below md the cell is a column: title line, then chips.
      assert.ok(base.includes("flex-col"), classes);
      assert.ok(!base.includes("flex-row"), classes);
      const line = /data-issue-title-line="">([\s\S]*?)<\/span><span[^>]*data-issue-chips/.exec(
        inner!,
      );
      assert.ok(line, "the title line comes first, on its own");
      assert.match(line[1]!, /truncate font-medium text-fg/);
      assert.doesNotMatch(line[1]!, /data-issue-group-badge|Agent health</);
      // Nothing else takes the title's width below md: the tool's name is hidden there.
      if (/data-issue-tool/.test(line[1]!))
        assert.match(line[1]!, /class="contents max-md:hidden"><span[^>]*data-issue-tool/);
      if (/Agent health</.test(inner!) && /data-issue-group-badge/.test(inner!)) {
        both += 1;
        // The source chip is dropped on a narrow screen.
        assert.match(inner!, /class="shrink-0 max-md:hidden"><span[^>]*>Agent health/);
      }
    }
    assert.ok(both > 0, "a row with both chips was rendered");
  }
});

test("under the one list Agent health keeps the plan-locked count and the hidden issues with Show again", () => {
  const html = render(
    createElement(OneIssueList, {
      model,
      now: NOW,
      points: { "h-magnet": 2 },
      lockedCount: 4,
      upgradeHref: "/org/acme/billing",
      lockedPlan: "Plus",
      dismissed: [
        { id: "d1", kind: "latency_outlier", toolId: "export_report", label: "export_report" },
      ],
    }),
    { pathname: HEALTH },
  );
  assert.deepEqual(attributeValues(html, "data-signals-locked"), ["4"]);
  assert.deepEqual(attributeValues(html, "data-signals-dismissed"), ["1"]);
  assert.match(html, /Show again/);
  // Both come after the list.
  assert.ok(html.indexOf("<table") < html.indexOf("data-signals-locked"));
  // Without them, neither line shows.
  assert.doesNotMatch(healthPage(), /data-signals-locked|data-signals-dismissed/);
});
