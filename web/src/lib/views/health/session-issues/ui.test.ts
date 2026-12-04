// First: lets node load the components' stylesheet imports, and gives the router contexts.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { SessionIssuesSummary } from "@/components/console/health/v2/SessionIssuesSummary";
import { issueEffects } from "@/components/console/session-issues/effects";
import { HealthPanelBody, IssuePanelBody } from "@/components/console/session-issues/PanelBody";
import { SessionIssuesView } from "@/components/console/session-issues/SessionIssuesView";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { PROBLEM_GROUP_MEANING, problemGroup } from "@/lib/readings/trace-problems/groups";
import { testSession } from "@/lib/readings/trace-problems/testing";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import type {
  ProblemAnalysis,
  ProblemEventRow,
  RunSummary,
} from "@/lib/readings/trace-problems/types";
import { unavailableProblemsPage } from "@/lib/views/health/session-issues/page-load";
import { buildProblemsPage, type ProblemsCap } from "@/lib/views/health/session-issues/page-model";
import {
  DEFAULT_PROBLEMS_QUERY,
  type ProblemsQuery,
} from "@/lib/views/health/session-issues/paths";
import {
  type SessionIssuesSummaryModel,
  sessionIssuesSummary,
} from "@/lib/views/health/session-issues/summary-row";
import {
  attributeValues,
  render as renderWithRouter,
  visibleText,
} from "@/lib/views/tasks/test-support";
import { findDsViolations } from "../../../../../eslint-rules/ds-tokens.mjs";

/**
 * The Session issues page, rendered over the demo's reading: the five
 * figures, the three lists with their order in the URL, bursts marked on the
 * errors, tokens measured or estimated (never dollars), every state, the words a
 * founder reads (the product's nouns, no em dash, nothing under 12 px) and
 * what the Panel says about an issue and an error.
 */

const PROJECT = "22222222-2222-4222-8222-222222222222";
const ROOT = `/project/${PROJECT}`;
const PAGE = `${ROOT}/health/session-issues`;
const DAY = 86_400_000;
const ANCHOR = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR).toISOString();
/** Every issue shown, however few its sessions: the demo plants each kind in a few sessions, and the threshold has its own test. */
const T = { ...resolveProblemThresholds({}), minIssueSessions: 1 };

const demo = buildProblemsDemo({ anchorMs: ANCHOR });
/** A few sessions past the demo's 194, so the sessions list is cut; they sent no model call. */
const more = Array.from(
  { length: 8 },
  (_, i) =>
    testSession(`ses-unpriced-${i}`, ANCHOR - 2 * DAY + i * 3_600_000)
      .call("ledger_export", { error: "export quota exceeded for this workspace" })
      .call("ledger_export").rows,
);
const dense = analyzeProblems([...problemsDemoRows(demo.events), ...more.flat()], {
  thresholds: T,
  windowMs: PROBLEMS_DEMO_DAYS * DAY,
});
/** Traces with tool calls only: no model call, no argument size. */
const unpriced = analyzeProblems(
  Array.from(
    { length: 4 },
    (_, i) =>
      testSession(`ses-plain-${i}`, ANCHOR - DAY + i * 60_000)
        .calls(4, "crm_lookup", { error: "validation_failed", bytes: null })
        .call("crm_lookup", { bytes: null }).rows,
  ).flat(),
  { thresholds: T, windowMs: DAY },
);

function render(
  query: Partial<ProblemsQuery> = {},
  analysis: ProblemAnalysis = dense,
  capped: ProblemsCap | null = null,
): string {
  const model = buildProblemsPage({
    projectId: PROJECT,
    query: { ...DEFAULT_PROBLEMS_QUERY, ...query },
    analysis,
    capped,
  });
  return renderWithRouter(
    createElement(SessionIssuesView, {
      model,
      windows: [7, 30].map((days) => ({
        href: `${PAGE}?days=${days}`,
        label: `${days} days`,
        active: days === 7,
      })),
      now: NOW,
    }),
    { pathname: PAGE },
  );
}

const OLD_NOUNS =
  /\bworkflows?\b|tool craft|suggestions?\b|\bsignals?\b|\bjev\b|bm25|wilson|\btopics?\b|\bproblems?\b/i;

function assertHouseRules(html: string, where: string) {
  const text = visibleText(html);
  assert.doesNotMatch(text, OLD_NOUNS, `${where}: the product's nouns only`);
  assert.doesNotMatch(html, /—/, `${where}: no em dash`);
  assert.doesNotMatch(
    html,
    /text-\[(9|10|11)px\]|class="[^"]*\buppercase\b/,
    `${where}: nothing under 12 px, no eyebrows`,
  );
  const violations = [...html.matchAll(/class="([^"]*)"/g)].flatMap((match) =>
    findDsViolations(match[1]!),
  );
  assert.deepEqual([...new Set(violations)], [], `${where}: semantic tokens only`);
  assert.ok(
    !attributeValues(html).some((value) => /quota exceeded|upstream/i.test(value)),
    `${where}: an error's words are never in an attribute`,
  );
}

/** The header cells of the first table, in order: [text, aria-sort, href]. */
function headers(html: string): [string, string | null, string | null][] {
  const first = html.slice(0, html.indexOf("</table>"));
  return [...first.matchAll(/<th([^>]*)>([\s\S]*?)<\/th>/g)].map((match) => [
    visibleText(match[2]!).trim(),
    /aria-sort="([^"]+)"/.exec(match[1]!)?.[1] ?? null,
    /href="([^"]+)"/.exec(match[2]!)?.[1]?.replaceAll("&amp;", "&") ?? null,
  ]);
}

const count = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].length;
/** Text as React writes it into markup. */
const escaped = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");

test("the page: a crumb to Agent health, five figures, the switch between the three lists and the issues worst first", () => {
  const html = render();
  assertHouseRules(html, "issues");
  const text = visibleText(html);
  assert.match(html, /<h1[^>]*>Session issues<\/h1>/);
  assert.ok(html.includes(`href="${ROOT}/health"`), "the crumb");
  for (const label of [
    "Sessions with an issue",
    "Failed calls",
    "Errors with no detail",
    "Time in tools",
    "Tokens",
  ])
    assert.ok(text.includes(label), label);
  assert.equal(
    count(html.slice(0, html.indexOf("</dl>")), /<dt/g),
    5,
    "five figures lead the page",
  );
  assert.match(text, new RegExp(`of ${dense.totals.sessions} sessions`));
  assert.doesNotMatch(text, /\$/, "tokens, never dollars");

  // One list: no switch between lists (Sessions and Errors were taken out), only the groups, All first.
  assert.ok(!html.includes("view=errors") && !html.includes("view=sessions"), "no other list");
  assert.doesNotMatch(html, /aria-label="List"/);
  assert.match(text, new RegExp(`All\\s*${dense.problems.length}\\b`));
  // The groups of the fix each issue leads to, each with its count and its link.
  const groups = [...new Set(dense.problems.map((problem) => problemGroup(problem)))];
  assert.ok(groups.length > 1);
  for (const group of groups) assert.ok(html.includes(`href="${PAGE}?group=${group}"`), group);
  for (const label of ["Retry loop", "Loop", "Repeated search", "Unknown tool name"])
    assert.ok(text.includes(label), label);

  // One list of every issue, each saying its group; a group's fix line shows when the group is picked.
  assert.equal(count(html, /data-issue-row=/g), dense.problems.length);
  assert.equal(count(html, /data-issue-group-badge=/g), dense.problems.length);
  assert.doesNotMatch(html, /data-issue-group="/);
  for (const group of groups) {
    const one = render({ group });
    assert.ok(
      one.includes(`data-issue-group="${group}"`) &&
        (visibleText(one).includes(PROBLEM_GROUP_MEANING[group]) ||
          one.includes(escaped(PROBLEM_GROUP_MEANING[group]))),
      group,
    );
    assert.doesNotMatch(
      one,
      /data-issue-group-badge=/,
      `${group}: the picked group is not said again on each row`,
    );
  }
  // Only what the issue is, how often, what it causes and its share: no severity, no other groups beside it.
  assert.doesNotMatch(html, />(High|Medium|Low)<\/span>|data-issue-also=/);
  // What each issue causes, in the words Fix these first uses for it.
  const model = buildProblemsPage({
    projectId: PROJECT,
    query: DEFAULT_PROBLEMS_QUERY,
    analysis: dense,
  });
  assert.ok(model.list.view === "issues");
  for (const row of model.list.rows) {
    const parts = issueEffects(row, model.sent.tokensMeasured);
    if (parts.length > 0) assert.ok(text.includes(parts.join(" · ").replace(/\s+/g, " ")), row.id);
  }
  assert.equal(count(html, /role="(note|alert)"/g), 0, "no notice when the whole window was read");
});

test("each list is ordered from its header, and the order is in the URL", () => {
  const issues = headers(render());
  // The rank of the few to fix first, then what the issue is, how often, what it causes and its share.
  assert.deepEqual(
    issues.map(([label]) => label),
    ["#", "Issue", "Times", "Sessions", "What it causes", "Share of waste"],
  );
  assert.deepEqual(issues[0], ["#", null, null]);
  assert.deepEqual(issues[1], ["Issue", null, null]);
  // The open order (share of waste, largest first) points the other way; Times and Sessions start largest first.
  assert.deepEqual(issues[5], ["Share of waste", "descending", `${PAGE}?dir=asc`]);
  assert.deepEqual(issues[2], ["Times", null, `${PAGE}?sort=times`]);
  assert.deepEqual(issues[3], ["Sessions", null, `${PAGE}?sort=sessions`]);
  assert.deepEqual(issues[4], ["What it causes", null, null], "read, not ordered by");

  const bySessions = headers(render({ sort: "sessions", dir: "asc", kind: "slow_call", days: 30 }));
  assert.deepEqual(
    bySessions.find(([label]) => label === "Sessions"),
    ["Sessions", "ascending", `${PAGE}?kind=slow_call&sort=sessions&days=30`],
  );
});

test("every error is an issue, in the group of its fix: one row per tool and message, its message with the ids taken out", () => {
  const html = render();
  const model = buildProblemsPage({
    projectId: PROJECT,
    query: DEFAULT_PROBLEMS_QUERY,
    analysis: dense,
  });
  assert.ok(model.list.view === "issues");
  for (const group of dense.errors) {
    const row = model.list.rows.find((issue) => issue.id === `error_group:${group.id}`);
    assert.ok(row && ["errors", "outages", "tools"].includes(row.group), group.id);
    assert.ok(visibleText(html).includes(escaped(group.error.template)), group.id);
  }
  assert.doesNotMatch(html, /data-issue-row="[^"]*"[\s\S]*?lucide-wrench/, "no tool on the rows");
});

test("tokens, never dollars: measured where model calls were sent, estimated from arguments where not", () => {
  const measured = render();
  const measuredText = visibleText(measured);
  assert.match(
    measuredText,
    new RegExp(
      `Measured from model calls in ${dense.totals.pricedSessions} of ${dense.totals.sessions} sessions`,
    ),
  );
  assert.doesNotMatch(measuredText, /\$/);
  // Measured tokens are said as they are; estimated ones carry "≈".
  assert.match(measuredText, /\d[\d.,]*[KM]? tokens/);
  assert.doesNotMatch(measuredText, /≈ [\d.,]+[KM]? tokens/);

  {
    const html = render({}, unpriced);
    assertHouseRules(html, "without model calls");
    const text = visibleText(html);
    assert.match(text, /Tokens, estimated\s*≈/);
    assert.match(text, /From the arguments the calls carried; no model calls were sent/);
    assert.doesNotMatch(text, /\$/);
  }
});

test("the states: no sessions, a failed read, and a window cut short, with one notice at most", () => {
  const empty = render(
    { days: 30 },
    { ...dense, totals: { ...dense.totals, sessions: 0 }, problems: [], errors: [], sessions: [] },
  );
  assertHouseRules(empty, "empty");
  assert.match(visibleText(empty), /No sessions in the last 30 days/);
  assert.doesNotMatch(empty, /<table|<dt/);

  const failed = renderWithRouter(
    createElement(SessionIssuesView, {
      model: unavailableProblemsPage(PROJECT, DEFAULT_PROBLEMS_QUERY),
      windows: [],
      now: NOW,
    }),
    { pathname: PAGE },
  );
  assertHouseRules(failed, "unavailable");
  assert.match(failed, /role="alert"/);
  assert.match(visibleText(failed), /Couldn(&#x27;|')t load session issues/);
  assert.doesNotMatch(visibleText(failed), /No sessions/, "a failed read is not an empty project");
  assert.doesNotMatch(failed, /<table|<dt/);

  const capped = render({}, dense, { rowLimit: 120_000, since: ANCHOR - 3 * DAY });
  assertHouseRules(capped, "capped");
  assert.equal(count(capped, /role="(note|alert)"/g), 1);
  assert.match(
    visibleText(capped),
    /Showing the newest events only This window holds more than 120,000 events, so the oldest were left out\. Everything here is read from Nov 6, 2026, 12:00:00\sUTC on/,
  );
  assert.ok(
    capped.indexOf('role="note"') < capped.indexOf("<dl"),
    "the notice sits above the figures",
  );

  // Sessions with nothing wrong in them: the lists say so in place.
  const clean = analyzeProblems(
    testSession("ses-clean", ANCHOR - DAY)
      .call("crm_lookup")
      .model(900, 120).rows,
    { thresholds: T, windowMs: DAY },
  );
  assert.match(visibleText(render({}, clean)), /No issues found/);
  assert.match(
    visibleText(
      render(
        { kind: "slow_call" },
        dense.problems.some((row) => row.kind === "slow_call")
          ? { ...dense, problems: dense.problems.filter((row) => row.kind !== "slow_call") }
          : dense,
      ),
    ),
    /No issues here/,
  );
});

test("the Panel: what happened, the cause to find, the bursts and up to five sessions that open with the issue's calls marked", () => {
  const model = buildProblemsPage({
    projectId: PROJECT,
    query: { ...DEFAULT_PROBLEMS_QUERY, kind: "error_burst" },
    analysis: dense,
  });
  assert.ok(model.list.view === "issues");
  const issue = model.list.rows[0]!;
  const html = renderWithRouter(
    createElement(IssuePanelBody, { projectId: PROJECT, issue, days: 30, now: NOW }),
    { pathname: PAGE },
  );
  assertHouseRules(html, "issue panel");
  const text = visibleText(html);
  for (const heading of ["What happened", "Find the cause", "Error", "Bursts", "Sessions"])
    assert.match(html, new RegExp(`<h3[^>]*>${heading}`), heading);
  assert.match(text, /within minutes of each other/);
  // No change is suggested: its evidence, to copy for an agent that can read the code.
  assert.match(text, /Ratel does not see your code, so it suggests no change here/);
  assert.match(text, /Copy for your coding agent/);
  assert.doesNotMatch(text, /Look for an outage|No fix in the agent/);
  assert.equal(count(html, /<li/g), issue.bursts.length + issue.examples.length);
  assert.ok(issue.examples.length > 0 && issue.examples.length <= 5);
  assert.match(text, /\d+ errors? in \d+ sessions/);
  assert.match(text, /Nov \d+, 2026, \d\d:\d\d:\d\d\sUTC, for /);
  for (const example of issue.examples) {
    // The issue and the window it was read over, never `tools=`: every call of the tool would be marked.
    // The issue, its window and when it happened in the session (where its calls are read when the session has no turns).
    assert.ok(
      html.includes(
        `href="${ROOT}/health/session-issues/sessions/${encodeURIComponent(example.sessionId)}?issue=${encodeURIComponent(issue.id)}&amp;days=30&amp;at=${example.at}"`,
      ),
      example.sessionId,
    );
  }
  assert.doesNotMatch(html, /[?&]tools=/);
  // See it in a trace: the newest session, with the issue's calls marked.
  const newest = issue.examples[0]!;
  assert.ok(
    html.includes(`data-issue-see-it=""`) &&
      html.includes(
        `href="${ROOT}/health/session-issues/sessions/${encodeURIComponent(newest.sessionId)}?issue=${encodeURIComponent(issue.id)}&amp;days=30&amp;at=${newest.at}"`,
      ),
  );

  // An error's panel: what it means, what the agent did next (every failure one way), what the traces hold.
  const errorIssue = buildProblemsPage({
    projectId: PROJECT,
    query: DEFAULT_PROBLEMS_QUERY,
    analysis: dense,
  }).list.rows.find((row) => row.kind === "error_group" && row.examples.length > 0)!;
  const panel = renderWithRouter(
    createElement(IssuePanelBody, { projectId: PROJECT, issue: errorIssue, days: 7, now: NOW }),
    { pathname: PAGE },
  );
  assertHouseRules(panel, "error panel");
  const words = visibleText(panel);
  for (const label of [
    "Sessions",
    "Calls",
    "Tool time",
    "Tokens",
    "What the agent did next",
    "What the traces hold",
  ])
    assert.ok(words.includes(label), label);
  const m = errorIssue.metrics as Record<string, number>;
  assert.equal(
    m.recovered! + m.failedAgain! + m.movedOn! + m.endedSession!,
    errorIssue.calls,
    "every failure goes one way",
  );
  assert.match(panel, /data-error-explanation="/, "what the error means");
  assert.match(panel, /data-error-detail="/);
  // Its sessions open on Session issues' own page; the default week leaves `days` out.
  for (const example of errorIssue.examples) {
    assert.ok(
      panel.includes(
        `href="${ROOT}/health/session-issues/sessions/${encodeURIComponent(example.sessionId)}?issue=${encodeURIComponent(errorIssue.id)}&amp;at=${example.at}"`,
      ),
      example.sessionId,
    );
  }

  // Without model calls an issue's tokens are an estimate, marked with "≈".
  const sized = analyzeProblems(
    Array.from(
      { length: 4 },
      (_, i) =>
        testSession(`ses-sized-${i}`, ANCHOR - DAY + i * 60_000).calls(4, "crm_lookup", {
          error: "validation_failed",
          bytes: 400,
        }).rows,
    ).flat(),
    { thresholds: T, windowMs: DAY },
  );
  const noModels = buildProblemsPage({
    projectId: PROJECT,
    query: DEFAULT_PROBLEMS_QUERY,
    analysis: sized,
  });
  assert.ok(noModels.list.view === "issues");
  const withTokens = noModels.list.rows.find((row) => row.tokens > 0)!;
  assert.match(
    visibleText(
      renderWithRouter(
        createElement(IssuePanelBody, { projectId: PROJECT, issue: withTokens, days: 7, now: NOW }),
        { pathname: PAGE },
      ),
    ),
    /Tokens\s*≈/,
  );
});

test("the layout and the page are both behind the switch, for the project's organization", () => {
  const read = (file: string) =>
    readFileSync(
      new URL(
        `../../../../app/(console)/project/[projectId]/health/session-issues/${file}`,
        import.meta.url,
      ),
      "utf8",
    );
  // The gate sits in the layout, above the loading skeleton that carries the page's name; the page checks again.
  for (const file of ["layout.tsx", "page.tsx", "sessions/[sessionId]/page.tsx"]) {
    const source = read(file);
    assert.match(
      source,
      /if \(!\(await sessionIssuesEnabled\(organization\)\)\) notFound\(\);/,
      file,
    );
    assert.match(source, /getProjectScope\(projectId\)/, file);
  }
});

test("the issues the Pareto names are the list's first rows, ranked and marked Fix first; the analysis itself is on Agent health", () => {
  const model = buildProblemsPage({
    projectId: PROJECT,
    query: DEFAULT_PROBLEMS_QUERY,
    analysis: dense,
  });
  assert.ok(model.focus && model.list.view === "issues");
  const html = render();
  assertHouseRules(html, "fix first");
  // No Pareto section here: no chart, no savings, no list of causes.
  assert.doesNotMatch(html, /Fix these first|data-pareto-chart=|data-fix-first|Fewer tokens/);
  const few = model.focus.causes.length;
  const marks = [...html.matchAll(/data-issue-fix-first="(\d+)"/g)].map((match) =>
    Number(match[1]),
  );
  assert.deepEqual(
    marks,
    Array.from({ length: few }, (_, i) => i + 1),
  );
  assert.deepEqual(
    model.list.rows.slice(0, few).map((row) => row.id),
    model.focus.causes.map((cause) => cause.problemId),
  );
  // A group keeps the marks of its own, ranked as on the whole list.
  const one = render({ group: model.list.rows[0]!.group });
  assert.match(one, /data-issue-fix-first="1"/);
});

test("an issue leads to its fix: the row's next step and the Panel open it on Fixes; without one, the next step is to find the cause", () => {
  const model = buildProblemsPage({
    projectId: PROJECT,
    query: DEFAULT_PROBLEMS_QUERY,
    analysis: dense,
  });
  assert.ok(model.list.view === "issues");
  const withFix = model.list.rows.find((row) => row.kind === "error_group" && row.error?.noDetail)!;
  const outage = model.list.rows.find((row) => row.kind === "error_burst")!;
  assert.ok(withFix && outage);
  const href = `${ROOT}/improvement/fixes?peek=session%3Aabc`;
  const fixLinks = {
    [withFix.id]: {
      fixId: "session:abc",
      href,
      title: "Make it fail clearly",
      group: "tools" as const,
      action: "Fix",
    },
  };
  const view = (links: typeof fixLinks | null) =>
    renderWithRouter(
      createElement(SessionIssuesView, { model, windows: [], now: NOW, fixLinks: links }),
      { pathname: PAGE },
    );

  // The fixes were read: one more column, the issue's fix as a link, and every other issue to investigate.
  const html = view(fixLinks);
  assertHouseRules(html, "issues with their fixes");
  assert.ok(headers(html).some(([label]) => label === "Next step"));
  assert.equal(count(html, /data-issue-fix="session:abc"/g), 1);
  assert.ok(html.includes(`href="${escaped(href)}"`));
  assert.equal(count(html, /data-issue-investigate=""/g), dense.problems.length - 1);
  // Not read: the list is as it was, without the column.
  const bare = view(null);
  assert.equal(
    headers(bare).some(([label]) => label === "Next step"),
    false,
  );
  assert.doesNotMatch(bare, /data-issue-fix=|data-issue-investigate=/);

  // The Panel: the fix by its name, and where to open it.
  const panel = renderWithRouter(
    createElement(IssuePanelBody, {
      projectId: PROJECT,
      issue: withFix,
      days: 30,
      now: NOW,
      fix: fixLinks[withFix.id]!,
    }),
    { pathname: PAGE },
  );
  assertHouseRules(panel, "issue panel with its fix");
  const text = visibleText(panel);
  assert.match(text, /Make it fail clearly\. Open the fix/);
  assert.ok(panel.includes(`href="${escaped(href)}"`));
  assert.doesNotMatch(panel, /data-issue-investigate=/);
  // Without a fix it says what to copy, and suggests no change of its own.
  for (const issue of [withFix, outage]) {
    const none = renderWithRouter(
      createElement(IssuePanelBody, { projectId: PROJECT, issue, days: 30, now: NOW }),
      { pathname: PAGE },
    );
    assertHouseRules(none, "issue panel without a fix");
    assert.match(none, /data-issue-investigate=""/);
    assert.doesNotMatch(none, /data-issue-suggestion=|data-issue-fix=/);
    assert.doesNotMatch(
      visibleText(none),
      /What to change|Expected change|say why it failed: today/,
    );
  }
});

test("Agent health's own issues are rows of the same list, under the same groups, opening on Agent health; one a session issue tells is named in its Panel", () => {
  const model = buildProblemsPage({
    projectId: PROJECT,
    query: DEFAULT_PROBLEMS_QUERY,
    analysis: dense,
  });
  assert.ok(model.list.view === "issues");
  const first = model.list.rows[0]!;
  const health = {
    rows: [
      {
        id: "health:s1",
        signalId: "s1",
        kind: "magnet",
        title: "Wrong tool keeps showing up",
        group: "tools" as const,
        claim: "search_all is shown and not picked.",
        cost: "It takes a place in 41% of lists.",
        times: 509,
        toolIds: ["search_all"],
        href: `${ROOT}/health#signal-s1`,
      },
      {
        id: "health:s2",
        signalId: "s2",
        kind: "token_heavy",
        title: "Requests that use many tokens",
        group: "cost" as const,
        claim: "12 requests used over 80K tokens.",
        cost: "",
        times: 12,
        toolIds: [],
        href: `${ROOT}/health#signal-s2`,
      },
    ],
    matched: {
      [first.id]: [{ signalId: "s3", title: "Slow tool", href: `${ROOT}/health#signal-s3` }],
    },
  };
  const fixLinks = {
    "health:s1": {
      fixId: "rewrite:r1",
      href: `${ROOT}/improvement/fixes?peek=rewrite%3Ar1`,
      title: "Rewrite search_all's searchable description",
      group: "descriptions" as const,
      action: "Update description",
    },
  };
  const view = (
    query: Partial<ProblemsQuery>,
    withHealth: typeof health | null = health,
    showHealth = true,
  ) =>
    renderWithRouter(
      createElement(SessionIssuesView, {
        model: buildProblemsPage({
          projectId: PROJECT,
          query: { ...DEFAULT_PROBLEMS_QUERY, ...query },
          analysis: dense,
        }),
        windows: [],
        now: NOW,
        fixLinks,
        health: withHealth,
        showHealth,
      }),
      { pathname: PAGE },
    );

  // By default the list is the session issues alone: one line says how many Agent health has, and lists them when asked.
  const alone = view({}, health, false);
  assert.equal(count(alone, /data-health-issue-row=/g), 0);
  assert.match(alone, /data-health-more="2"/);
  assert.match(
    visibleText(alone),
    /Agent health reports 2 issues of its own.*List them here · Open Agent health/,
  );
  assert.match(visibleText(alone), new RegExp(`All ${dense.problems.length} `));
  assert.ok(alone.includes("health=1"));
  // An issue whose fix was marked applied says so on its row, with what the readings since say.
  const marked = renderWithRouter(
    createElement(SessionIssuesView, {
      model: buildProblemsPage({
        projectId: PROJECT,
        query: DEFAULT_PROBLEMS_QUERY,
        analysis: dense,
      }),
      windows: [],
      now: NOW,
      applied: { [first.id]: "Too early to say" },
    }),
    { pathname: PAGE },
  );
  assert.equal(count(marked, /data-issue-applied=/g), 1);
  assert.match(visibleText(marked), /Fix applied · Too early to say/);

  const html = view({});
  assertHouseRules(html, "issues with Agent health's");
  // After the session issues, marked, with their count and what they cost in Agent health's words.
  assert.equal(count(html, /data-health-issue-row=/g), 2);
  assert.ok(html.lastIndexOf("data-issue-row=") < html.indexOf("data-health-issue-row="));
  const text = visibleText(html);
  assert.match(
    text,
    /Wrong tool keeps showing up Agent health Tool related 509 .*It takes a place in 41% of lists\./,
  );
  assert.match(
    text,
    /Requests that use many tokens Agent health Cost 12 .*12 requests used over 80K tokens\./,
  );
  // Its fix, as Fixes has it.
  assert.equal(count(html, /data-issue-fix="rewrite:r1"/g), 1);
  // The groups count both; All is every row of the list.
  assert.match(text, new RegExp(`All ${model.counts.issues + 2} `));
  const tools = model.groups.find((entry) => entry.group === "tools")?.count ?? 0;
  assert.match(text, new RegExp(`Tool related ${tools + 1} `));
  // A group shows its own; a kind is a session issue's, so choosing one leaves Agent health's out.
  assert.equal(count(view({ group: "cost" }), /data-health-issue-row=/g), 1);
  assert.equal(count(view({ group: "latency" }), /data-health-issue-row=/g), 0);
  assert.equal(count(view({ kind: "error_group" }), /data-health-issue-row=/g), 0);
  // Not read: the list is the session issues alone, as before.
  assert.equal(
    view({}, null),
    renderWithRouter(createElement(SessionIssuesView, { model, windows: [], now: NOW, fixLinks }), {
      pathname: PAGE,
    }),
  );

  // The Panel of a session issue Agent health tells too names it, with a link there.
  const panel = renderWithRouter(
    createElement(IssuePanelBody, {
      projectId: PROJECT,
      issue: first,
      days: 30,
      now: NOW,
      also: health.matched[first.id],
    }),
    { pathname: PAGE },
  );
  assertHouseRules(panel, "issue panel with Agent health's issue");
  assert.match(panel, /<h3[^>]*>Agent health reports it too/);
  assert.ok(panel.includes(`href="${ROOT}/health#signal-s3"`));
  assert.match(visibleText(panel), /Slow tool Open in Agent health/);
});

test("what was not shown and why: patterns withheld for want of evidence, and what to send to judge them", () => {
  const model = {
    ...buildProblemsPage({ projectId: PROJECT, query: DEFAULT_PROBLEMS_QUERY, analysis: dense }),
    gaps: [],
  };
  // Nothing withheld and nothing missing: no note at all.
  assert.doesNotMatch(
    renderWithRouter(createElement(SessionIssuesView, { model, windows: [], now: NOW }), {
      pathname: PAGE,
    }),
    /data-withheld=/,
  );
  const withheld = {
    ...model,
    withheld: [
      { reason: "no_baseline_change" as const, issues: 15, sessions: 540 },
      { reason: "no_error_text" as const, issues: 14, sessions: 400 },
    ],
    gaps: [
      {
        key: "error_text" as const,
        missing: "0% of 1,371 failed calls carry a reason; the rest carry only a code.",
        hides: "Why a tool failed.",
        send: "The tool's error message with each failed call.",
      },
    ],
  };
  const html = renderWithRouter(
    createElement(SessionIssuesView, { model: withheld, windows: [], now: NOW }),
    { pathname: PAGE },
  );
  assertHouseRules(html, "withheld note");
  assert.match(html, /data-withheld="29"/);
  assert.match(html, /data-gaps="1"/);
  const text = visibleText(html);
  assert.match(text, /29 patterns not shown as issues/);
  assert.match(text, /1 thing to send to judge more/);
  // Issues with their cause in the traces but too small for a row: counted first, by kind.
  const small = renderWithRouter(
    createElement(SessionIssuesView, {
      model: {
        ...withheld,
        minor: [
          { kind: "error_group" as const, issues: 6, sessions: 31 },
          { kind: "guessed_tool" as const, issues: 2, sessions: 12 },
        ],
      },
      windows: [],
      now: NOW,
    }),
    { pathname: PAGE },
  );
  assertHouseRules(small, "smaller issues");
  assert.match(small, /data-minor="8"/);
  assert.match(visibleText(small), /8 smaller issues · 29 patterns not shown as issues/);
  assert.match(visibleText(small), /6 Error 2 Unknown tool name/);
});

test("an issue of Agent health opens in the same Panel: its claim, its fix, its tool's calls on Traces and its evidence on Agent health", () => {
  const issue = {
    id: "health:s1",
    signalId: "s1",
    kind: "error_loop",
    title: "Keeps failing",
    group: "errors" as const,
    claim: "save_note failed 40 times in a row.",
    cost: "It costs 40 calls.",
    times: 40,
    toolIds: ["save_note"],
    href: `/project/${PROJECT}/health#signal-s1`,
  };
  const fix = {
    fixId: "session:a",
    href: `/project/${PROJECT}/improvement/fixes?peek=session%3Aa`,
    title: "Make save_note fail clearly",
    group: "tools" as const,
    action: "Make it fail clearly",
  };
  const html = renderWithRouter(
    createElement(HealthPanelBody, { projectId: PROJECT, issue, fix }),
    { pathname: PAGE },
  );
  assertHouseRules(html, "Agent health panel");
  const text = visibleText(html);
  assert.match(text, /save_note failed 40 times in a row\. It costs 40 calls\./);
  assert.match(text, /Open the fix on Fixes/);
  assert.match(text, /Failed calls of save_note Open in Traces/);
  assert.ok(html.includes(`/project/${PROJECT}/traces/spans?tool=save_note&amp;errorOnly=1`));
  assert.match(text, /The issue, with its evidence Open in Agent health/);
  // A cost issue about no one tool: no Traces link, no fix open.
  const bare = visibleText(
    renderWithRouter(
      createElement(HealthPanelBody, {
        projectId: PROJECT,
        issue: { ...issue, group: "cost" as const, toolIds: [], cost: "" },
      }),
      { pathname: PAGE },
    ),
  );
  assert.match(bare, /No fix is open for it on Fixes\./);
  assert.doesNotMatch(bare, /Open in Traces/);
});

test("the row on Agent health's Summary: the few issues to look at first, or a line that says there are none, and always the way to the page", () => {
  const summaryOf = (analysis: ProblemAnalysis): SessionIssuesSummaryModel =>
    sessionIssuesSummary(
      buildProblemsPage({
        projectId: PROJECT,
        query: { ...DEFAULT_PROBLEMS_QUERY, days: 30 },
        analysis,
      }),
      ANCHOR,
    );
  const block = (model: SessionIssuesSummaryModel) =>
    renderWithRouter(createElement(SessionIssuesSummary, { model }), {
      pathname: `${ROOT}/health`,
    });

  const ready = summaryOf(
    analyzeProblems(problemsDemoRows(demo.events), { windowMs: PROBLEMS_DEMO_DAYS * DAY }),
  );
  const html = block(ready);
  assert.match(html, /data-health-session-issues="ready"/);
  assert.match(html, /data-session-issues-open=""/);
  assert.ok(html.includes(`${ROOT}/health/session-issues?days=30`));
  const few = ready.top.length;
  assert.ok(few > 0 && few < ready.issueCount, "only the few, not every issue");
  assert.equal((html.match(/data-summary-issue=/g) ?? []).length, few);
  assert.doesNotMatch(html, /data-issue-row=/);

  const clean = block(
    summaryOf(
      analyzeProblems(testSession("ses-clean", ANCHOR - DAY).call("crm_lookup").rows, {
        windowMs: DAY,
      }),
    ),
  );
  assert.match(clean, /data-health-session-issues="none"/);
  assert.match(clean, /data-session-issues-open=""/, "the page is still one click away");

  const noWaste = block({ ...ready, focus: null, top: [] });
  assert.match(noWaste, /data-health-session-issues="no_waste"/);
});

test("Ended without an answer: the Panel says what task completion read, and links to Root cause analysis only where it is on", () => {
  // 120 runs of two model calls and three tool calls; every sixth ends on a model call that reports nothing.
  const start = ANCHOR - 7 * 86_400_000;
  const base = {
    invocationId: null,
    toolId: null,
    tookMs: null,
    error: null,
    argsBytes: null,
    argHash: null,
    requestedToolId: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
  };
  const rows: ProblemEventRow[] = [];
  const runs: RunSummary[] = [];
  for (let i = 0; i < 120; i += 1) {
    const at = start + i * 3_600_000;
    const traceId = `run-${i}`;
    const sessionId = `ses-${i % 17}`;
    const cut = i % 6 === 0;
    const durationMs = cut ? 30_000 + (i % 4) * 30 : 5_000 + (i % 5) * 700;
    runs.push({
      traceId,
      at,
      durationMs,
      completion: cut && i % 12 === 0 ? "completed" : cut ? "not_completed" : "completed",
    });
    rows.push({
      ...base,
      id: `${traceId}-a`,
      type: "otlp_model_call",
      sessionId,
      at,
      traceId,
      model: "m",
      finishReason: "tool-calls",
      inputTokens: 500,
      outputTokens: 30,
    });
    for (let k = 0; k < 3; k += 1)
      rows.push({
        ...base,
        id: `${traceId}-${k}`,
        type: "invoke_end",
        sessionId,
        at: at + 200 + k * 400,
        toolId: "crm_lookup",
        tookMs: 200,
        traceId,
      });
    rows.push({
      ...base,
      id: `${traceId}-z`,
      type: "otlp_model_call",
      sessionId,
      at: at + durationMs - 50,
      traceId,
      model: "m",
      ...(cut ? {} : { finishReason: "stop", inputTokens: 700, outputTokens: 60 }),
    });
  }
  const model = buildProblemsPage({
    projectId: PROJECT,
    query: { ...DEFAULT_PROBLEMS_QUERY, kind: "run_no_answer" },
    analysis: analyzeProblems(rows, { requireEvidence: true, runs }),
  });
  assert.ok(model.list.view === "issues");
  const issue = model.list.rows[0]!;
  assert.equal(issue.kind, "run_no_answer");
  assert.equal(
    issue.occurrences,
    10,
    "20 ended without an answer; 10 had their task completed anyway",
  );

  const panel = (rootCausesHref: string | null) =>
    renderWithRouter(
      createElement(IssuePanelBody, {
        projectId: PROJECT,
        issue,
        days: 30,
        now: NOW,
        rootCausesHref,
      }),
      { pathname: PAGE },
    );
  const href = `${ROOT}/health?panel=root-causes`;
  const on = panel(href);
  assertHouseRules(on, "ended without an answer panel");
  const text = visibleText(on);
  assert.match(text, /10 runs of 110 ended without an answer, 10 at 30(\.\d)? seconds/);
  assert.match(
    text,
    /Of 20 runs that ended without an answer, the task was completed anyway in 10 \(not counted here\), not completed in 10 and not read in 0\./,
  );
  // No change is suggested: the cause is in the customer's code.
  assert.match(text, /Ratel does not see your code, so it suggests no change here/);
  assert.match(on, /<h3[^>]*>Task completion/);
  assert.ok(on.includes(`href="${escaped(href)}"`), "the link to Root cause analysis");

  const off = panel(null);
  assert.doesNotMatch(off, /data-issue-root-causes/);
  assert.doesNotMatch(off, /<h3[^>]*>Task completion/);
});

test("the page hands the Panel its link to Root cause analysis only with task completion on", () => {
  const page = readFileSync(
    new URL(
      "../../../../app/(console)/project/[projectId]/health/session-issues/page.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    page,
    /\(await sentimentAnalysisEnabled\(organization\)\)\s*\?\s*rootCausesHref\(project\.id, \{ days: query\.days \}\)\s*:\s*null/,
  );
  assert.match(page, /rootCausesHref=\{rootCauses\}/);
});
