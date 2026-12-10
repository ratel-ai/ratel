import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { AskAboutIssueButton } from "@/components/console/agent/AskAboutIssue";
import { IssuePanelBody } from "@/components/console/session-issues/PanelBody";
import { WithheldNote } from "@/components/console/session-issues/WithheldNote";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchSuccess, dispatchOperation } from "@/lib/mcp/dispatch";
import {
  defaultHealthDeps,
  type HealthOperationDeps,
  healthOperations,
} from "@/lib/mcp/operations/health";
import { buildRegistry } from "@/lib/mcp/registry";
import type { Organization } from "@/lib/platform/organizations";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import type { ProblemAnalysis } from "@/lib/readings/trace-problems/types";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import { askAboutIssueText } from "../session-issues/ask-agent";
import type { IssueFixLink } from "../session-issues/fix-links";
import type { ProblemsPageRequest } from "../session-issues/page-load";
import { buildProblemsPage, type IssueRow } from "../session-issues/page-model";
import { DEFAULT_PROBLEMS_QUERY } from "../session-issues/paths";
import { FINDING_MARK, shownFinding } from "./shown";
import type { IssueFinding } from "./store";

/**
 * The issue judge's findings in the list and the Panel (RC-2068): nothing a model wrote shows
 * without `sessionIssueJudge`; a finding that passed its check shows its problem, its cause with
 * the counts and its fix, marked; a rule's own next step comes first; a Hypothesis shows nothing;
 * a row to look at read as usual leaves the list for the held-back patterns; and "Ask the agent
 * about this issue" shows only with the agent.
 */

const PROJECT = "22222222-2222-4222-8222-222222222222";
const PAGE = `/project/${PROJECT}/health/session-issues`;
const DAY = 86_400_000;
const ANCHOR = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR).toISOString();
const MODEL_WORDS = "MODEL-WRITTEN";

const demo = buildProblemsDemo({ anchorMs: ANCHOR });
const analysis = analyzeProblems(problemsDemoRows(demo.events), {
  thresholds: { ...resolveProblemThresholds({}), minIssueSessions: 1 },
  windowMs: PROBLEMS_DEMO_DAYS * DAY,
  requireEvidence: true,
});
assert.ok(analysis.problems.length >= 3, "the demo lists a few issues");

const COUNTS = { withAnswered: 20, withYes: 17, withoutAnswered: 20, withoutYes: 2 };

function finding(over: Partial<IssueFinding> = {}): IssueFinding {
  return {
    verdict: "real",
    problem: `${MODEL_WORDS} problem: the agent calls the lookup again after it failed.`,
    cause: `${MODEL_WORDS} cause: the lookup is sent an empty account id.`,
    checkQuestion: "Was the account id empty?",
    fix: {
      what: `${MODEL_WORDS} fix: send the account id the user gave.`,
      steps: ["Read the id from the message", "Pass it to the lookup"],
    },
    citations: [],
    tier: "supported",
    checkCounts: COUNTS,
    judgedAt: new Date(ANCHOR),
    showCause: true,
    normal: false,
    ...over,
  };
}

const LONG = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");

const FIX: IssueFixLink = {
  fixId: "f1",
  href: `/project/${PROJECT}/improvement/fixes?peek=session%3Af1`,
  title: "Send the account id the tool asks for",
  group: "descriptions",
  action: "Update description",
};

const pageOf = (findings?: Map<string, IssueFinding>, read: ProblemAnalysis = analysis) =>
  buildProblemsPage({
    projectId: PROJECT,
    query: DEFAULT_PROBLEMS_QUERY,
    analysis: read,
    ...(findings ? { findings } : {}),
  });
const rowsOf = (page: ReturnType<typeof pageOf>): readonly IssueRow[] =>
  page.state === "ready" ? page.list.rows : [];

const panel = (row: IssueRow, fix: IssueFixLink | null = null, short = true) =>
  render(
    createElement(IssuePanelBody, {
      projectId: PROJECT,
      issue: row,
      days: 7,
      now: NOW,
      fix,
      ...(short ? { short: { share: 0.12, fixFirst: true } } : {}),
    }),
    { pathname: PAGE },
  );

function split(html: string): { top: string; details: string } {
  const start = html.indexOf("data-panel-top");
  const fold = html.indexOf("data-panel-details");
  assert.ok(start >= 0 && fold > start, "a top, then the fold");
  const before = html.slice(start, fold);
  return { top: before.slice(0, before.lastIndexOf(">Details<")), details: html.slice(fold) };
}
const words = (html: string) => visibleText(`<x ${html}`).trim().split(" ").filter(Boolean).length;
const headings = (html: string) => [...html.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map((m) => m[1]!);
const escaped = (text: string) => text.replace(/'/g, "&#x27;");

/** A listed row with no next step of the rules' own: supported, no cause found, no fix. */
const plainRow = (findingOf?: IssueFinding): IssueRow => {
  const row = rowsOf(pageOf())[0]!;
  const bare: IssueRow = { ...row, tier: "supported", cause: undefined };
  const shown = findingOf ? shownFinding(findingOf) : null;
  return shown ? { ...bare, finding: shown } : bare;
};

test("with the switch off no row carries a finding, and no model words are in the Panel", () => {
  const page = pageOf();
  assert.ok(rowsOf(page).every((row) => row.finding === undefined));
  assert.equal(page.judgedNormal, undefined);
  for (const row of rowsOf(page)) {
    for (const html of [panel(row), panel(row, FIX), panel(row, null, false)]) {
      assert.doesNotMatch(html, /data-finding|Ratel&#x27;s agent|Written by/);
    }
  }
});

test("a finding that passed shows its problem, its cause with the counts and its fix, marked", () => {
  const [first] = rowsOf(pageOf());
  const page = pageOf(new Map([[first!.id, finding()]]));
  const row = rowsOf(page).find((one) => one.id === first!.id)!;
  assert.deepEqual(row.finding?.counts, COUNTS);
  const { top, details } = split(panel({ ...row, tier: "supported", cause: undefined }));
  assert.deepEqual(headings(top), ["Problem", "Importance", "Cause and fix"]);
  assert.match(top, /MODEL-WRITTEN problem/);
  assert.match(top, /data-panel-next="finding"[^>]*>MODEL-WRITTEN cause/);
  assert.match(top, /\(17 of 20 sessions with it, 2 of 20 without\)/);
  assert.match(top, /Fix: MODEL-WRITTEN fix/);
  assert.ok(top.includes(escaped(FINDING_MARK)), "the mark is above the fold");
  // In full in Details, with the long counts sentence and the steps.
  assert.match(details, /True in 17 of 20 sessions with the issue, 2 of 20 without\./);
  assert.match(details, /Pass it to the lookup/);
  assert.ok(details.includes(escaped(FINDING_MARK)));
});

test("the Panel keeps 3 blocks and 60 words before the fold, however long the model wrote", () => {
  for (const over of [
    {},
    { problem: LONG, cause: LONG, fix: { what: LONG, steps: [] } },
    { problem: LONG, fix: null },
    { cause: "Short.", fix: { what: LONG, steps: [] } },
  ]) {
    const { top } = split(panel(plainRow(finding(over))));
    assert.ok((top.match(/<section/g) ?? []).length <= 3, visibleText(top));
    assert.ok(words(top) <= 60, `${words(top)} words: ${visibleText(top)}`);
    assert.ok(top.includes(escaped(FINDING_MARK)));
    assert.match(top, /17 of 20 sessions with it/);
  }
});

test("a rule's own fix or cause comes first; the finding is then inside Details", () => {
  const row = plainRow(finding());
  const withFix = split(panel(row, FIX));
  assert.match(withFix.top, /data-issue-fix="f1"/);
  assert.doesNotMatch(withFix.top, /MODEL-WRITTEN|data-finding/);
  assert.match(withFix.details, /data-finding=""[\s\S]*MODEL-WRITTEN cause/);

  const withCause = rowsOf(pageOf()).find((one) => one.tier !== "hypothesis" && one.cause?.cause);
  if (withCause) {
    const { top, details } = split(panel({ ...withCause, finding: shownFinding(finding())! }));
    assert.match(top, /data-panel-next="cause"/);
    assert.doesNotMatch(top, /MODEL-WRITTEN/);
    assert.match(details, /MODEL-WRITTEN cause/);
  }
});

test("a finding at tier Hypothesis shows no cause and no fix: the row stays To look at", () => {
  const withExamples = rowsOf(pageOf()).find((row) => row.examples.length > 0)!;
  const hypothesisRow: IssueRow = { ...withExamples, tier: "hypothesis" };
  const unproven = finding({ tier: "hypothesis", showCause: false, checkCounts: null });
  assert.equal(shownFinding(unproven), null);
  // Nor an unclear one, nor a supported one whose counts were not stored.
  assert.equal(shownFinding(finding({ verdict: "unclear", showCause: false })), null);
  assert.equal(shownFinding(finding({ checkCounts: null })), null);
  const page = pageOf(new Map([[withExamples.id, unproven]]), {
    ...analysis,
    problems: analysis.problems.map((problem) =>
      problem.id === withExamples.id ? { ...problem, tier: "hypothesis" as const } : problem,
    ),
  });
  const row = rowsOf(page).find((one) => one.id === withExamples.id)!;
  assert.equal(row.finding, undefined);
  const html = panel(row);
  const { top } = split(html);
  assert.deepEqual(headings(top), ["Problem", "Importance", "To look at"]);
  assert.doesNotMatch(html, /MODEL-WRITTEN|data-finding/);
  assert.doesNotMatch(panel(hypothesisRow), /MODEL-WRITTEN/);
});

test("a row To look at judged normal leaves the list and the Pareto, and is counted and listed with the held-back patterns", () => {
  const [look, other] = analysis.problems;
  const read: ProblemAnalysis = {
    ...analysis,
    problems: analysis.problems.map((problem) =>
      problem.id === look!.id ? { ...problem, tier: "hypothesis" as const } : problem,
    ),
  };
  const normal = finding({ verdict: "normal", showCause: false, normal: true });
  const page = pageOf(
    new Map([
      [look!.id, normal],
      // A row that is not to look at stays, whatever its verdict.
      [other!.id, { ...normal }],
    ]),
    read,
  );
  const ids = rowsOf(page).map((row) => row.id);
  assert.ok(!ids.includes(look!.id), "out of the list");
  assert.ok(ids.includes(other!.id) || other!.tier === "hypothesis");
  assert.equal(page.counts.issues, analysis.problems.length - 1);
  assert.ok(!(page.focus?.causes ?? []).some((cause) => cause.problemId === look!.id));
  const held = page.withheld.find((entry) => entry.reason === "judged_normal");
  assert.deepEqual(held, { reason: "judged_normal", issues: 1, sessions: look!.sessions });
  assert.deepEqual(
    page.judgedNormal?.map((row) => row.id),
    [look!.id],
  );
  const note = render(createElement(WithheldNote, { model: page }) as ReactElement);
  assert.match(note, /data-withheld-reason="judged_normal"/);
  assert.match(note, new RegExp(`data-judged-normal-issue="${look!.id.replace(/[|]/g, "\\|")}"`));
});

test("Ask the agent about this issue is absent without the agent, and asks with the issue filled in", () => {
  const row = plainRow(finding());
  // No agent provider: the `agents` flag is off for the organization.
  for (const html of [panel(row), panel(row, null, false)])
    assert.doesNotMatch(html, /data-ask-agent-issue|Ask the agent about this issue/);

  const text = askAboutIssueText(row);
  assert.ok(text.includes(row.id), "the issue's id");
  assert.match(text, new RegExp(`${row.sessions} session`));
  for (const tool of row.toolIds) assert.ok(text.includes(tool));
  assert.match(text, /true in 17 of 20 sessions with the issue/);

  const asked: [string, string][] = [];
  const button = AskAboutIssueButton({
    text,
    sending: false,
    onAsk: async (sent, how) => {
      asked.push([sent, how]);
      return true;
    },
  }) as ReactElement<{ onClick: () => void; children: unknown }>;
  assert.match(render(button), /data-ask-agent-issue=""[\s\S]*Ask the agent about this issue/);
  button.props.onClick();
  assert.deepEqual(asked, [[text, "interactive"]]);
});

/** get_session_issues: the same finding fields as the Panel with the switch on, none with it off. */
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};
const org = {
  id: "org-1",
  slug: "acme",
  planOverride: "pro",
  limitOverrides: {},
} as unknown as Organization;

async function readIssues(on: boolean) {
  const requests: ProblemsPageRequest[] = [];
  const first = analysis.problems[0]!;
  const deps: HealthOperationDeps = {
    ...defaultHealthDeps,
    getOrganization: async () => org,
    sessionIssuesEnabled: async () => true,
    sessionIssueWaitsEnabled: async () => false,
    sessionIssueCoverageEnabled: async () => false,
    issueArchiveEnabled: async () => false,
    sessionIssueJudgeEnabled: async () => on,
    loadSessionIssues: async (request) => {
      requests.push(request);
      return buildProblemsPage({
        projectId: request.projectId,
        query: request.query,
        analysis,
        ...(request.findings ? { findings: new Map([[first.id, finding()]]) } : {}),
      });
    },
    contentOptIn: async () => true,
    now: () => new Date("2026-11-10T00:00:00.000Z"),
  };
  const result = await dispatchOperation(
    "get_session_issues",
    { projectId: PROJECT, windowDays: 30 },
    { registry: buildRegistry(healthOperations(deps)), auth },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  return {
    requests,
    data: (result as DispatchSuccess).data as { issues: { id: string; finding?: unknown }[] },
    id: first.id,
  };
}

test("get_session_issues carries the finding with the switch on, and reads none with it off", async () => {
  const off = await readIssues(false);
  assert.equal(off.requests[0]!.findings, undefined);
  assert.doesNotMatch(JSON.stringify(off.data), /MODEL-WRITTEN|writtenBy/);

  const on = await readIssues(true);
  assert.equal(on.requests[0]!.findings, true);
  const issue = on.data.issues.find((one) => one.id === on.id);
  assert.deepEqual(issue?.finding, {
    writtenBy: FINDING_MARK,
    problem: finding().problem,
    cause: finding().cause,
    check: "true in 17 of 20 sessions with the issue, 2 of 20 without",
    counts: COUNTS,
    fix: finding().fix,
  });
});
