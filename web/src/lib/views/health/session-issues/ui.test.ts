// First: lets node load the components' stylesheet imports, and gives the router contexts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { SessionIssuesSummary } from "@/components/console/health/v2/SessionIssuesSummary";
import { HealthPanelBody, IssuePanelBody } from "@/components/console/session-issues/PanelBody";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { testSession } from "@/lib/readings/trace-problems/testing";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import type {
  ProblemAnalysis,
  ProblemEventRow,
  RunSummary,
} from "@/lib/readings/trace-problems/types";
import { buildProblemsPage } from "@/lib/views/health/session-issues/page-model";
import { DEFAULT_PROBLEMS_QUERY } from "@/lib/views/health/session-issues/paths";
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
 * Session issues over the demo's reading: what the Panel says about an issue
 * and an error, and the row on Agent health's Summary, with the words a founder
 * reads (the product's nouns, no em dash, nothing under 12 px).
 */

const PROJECT = "22222222-2222-4222-8222-222222222222";
const ROOT = `/project/${PROJECT}`;
/** Session issues open in Agent health's Panel. */
const PAGE = `${ROOT}/health`;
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

const count = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].length;
/** Text as React writes it into markup. */
const escaped = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");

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
  // Its sessions open on the session issue's own page; the default week leaves `days` out.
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

test("an issue leads to its fix: the Panel opens it on Fixes; without one, the next step is to find the cause", () => {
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

test("a session issue Agent health tells too is named in its Panel, with a link there", () => {
  const model = buildProblemsPage({
    projectId: PROJECT,
    query: DEFAULT_PROBLEMS_QUERY,
    analysis: dense,
  });
  assert.ok(model.list.view === "issues");
  const first = model.list.rows[0]!;
  const health = {
    matched: {
      [first.id]: [{ signalId: "s3", title: "Slow tool", href: `${ROOT}/health#signal-s3` }],
    },
  };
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
  // The way to every issue is Agent health on the same window: Session issues has no page.
  assert.ok(html.includes(`href="${ROOT}/health?days=30"`));
  assert.doesNotMatch(html, /\/health\/session-issues/);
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

test("Ended without an answer: the Panel says how many runs, at what time, and how they were read", () => {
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
    runs.push({ traceId, at, durationMs, failed: false });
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
  assert.equal(issue.occurrences, 20);

  const panel = renderWithRouter(
    createElement(IssuePanelBody, { projectId: PROJECT, issue, days: 30, now: NOW }),
    { pathname: PAGE },
  );
  assertHouseRules(panel, "ended without an answer panel");
  const text = visibleText(panel);
  assert.match(text, /20 runs of 120 ended without an answer, 20 at 30(\.\d)? seconds/);
  assert.match(text, /A run counts when its last model call was cut off/);
  assert.doesNotMatch(text, /[Tt]ask completion/);
  // No change is suggested: the cause is in the customer's code.
  assert.match(text, /Ratel does not see your code, so it suggests no change here/);
});
