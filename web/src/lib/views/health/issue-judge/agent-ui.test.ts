import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { archivedIssueItems } from "@/components/console/session-issues/ArchivedIssues";
import { FoundIssues } from "@/components/console/session-issues/FoundIssues";
import { IssuePanelBody } from "@/components/console/session-issues/PanelBody";
import { agentHref } from "@/lib/agents/paths";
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
import { render, visibleText } from "@/lib/views/tasks/test-support";
import type { ProblemsPageRequest } from "../session-issues/page-load";
import { buildProblemsPage, type IssueRow } from "../session-issues/page-model";
import { DEFAULT_PROBLEMS_QUERY } from "../session-issues/paths";
import type { FoundIssueRow } from "./found-rows";
import {
  AGENT_FINDING_MARK,
  FINDING_MARK,
  findingMarkWords,
  INVESTIGATION_LINK,
  investigationHref,
  type ShownFinding,
  shownFinding,
} from "./shown";
import type { IssueFinding } from "./store";

/**
 * The Project Agent's work on the pages (RC-2082, `sessionIssueModel`): a checked agent finding
 * shows in the Panel marked "Found by Ratel's agent, checked on your traces" with "See the
 * investigation" opening its thread, within 3 blocks and 60 words; a found issue shows "Found by
 * Ratel's agent in N of M runs", not counted in calls, with no cause until it passes; and
 * `get_session_issues` carries none of it with the switch off.
 */

const PROJECT = "22222222-2222-4222-8222-222222222222";
const PAGE = `/project/${PROJECT}/health/session-issues`;
const DAY = 86_400_000;
const ANCHOR = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR).toISOString();
const THREAD = "33333333-3333-4333-8333-333333333333";
const THREAD_HREF = `/project/${PROJECT}/agent?thread=${THREAD}`;
const COUNTS = { withAnswered: 20, withYes: 17, withoutAnswered: 20, withoutYes: 2 };
const LONG = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");

const demo = buildProblemsDemo({ anchorMs: ANCHOR });
const analysis = analyzeProblems(problemsDemoRows(demo.events), {
  thresholds: { ...resolveProblemThresholds({}), minIssueSessions: 1 },
  windowMs: PROBLEMS_DEMO_DAYS * DAY,
  requireEvidence: true,
});

function finding(over: Partial<IssueFinding> = {}): IssueFinding {
  return {
    verdict: "real",
    problem: "AGENT-WRITTEN problem: the lookup is called again after it failed.",
    cause: "AGENT-WRITTEN cause: the lookup is sent an empty account id.",
    checkQuestion: "Was the account id empty?",
    fix: { what: "AGENT-WRITTEN fix: send the account id.", steps: ["Pass it to the lookup"] },
    citations: [],
    tier: "supported",
    checkCounts: COUNTS,
    judgedAt: new Date(ANCHOR),
    showCause: true,
    normal: false,
    source: "agent",
    threadId: THREAD,
    ...over,
  };
}

const pageRows = (): readonly IssueRow[] => {
  const page = buildProblemsPage({ projectId: PROJECT, query: DEFAULT_PROBLEMS_QUERY, analysis });
  return page.state === "ready" ? page.list.rows : [];
};
const plainRow = (shown: ShownFinding | null): IssueRow => {
  const bare: IssueRow = { ...pageRows()[0]!, tier: "supported", cause: undefined };
  return shown ? { ...bare, finding: shown } : bare;
};
const panel = (row: IssueRow) =>
  render(
    createElement(IssuePanelBody, {
      projectId: PROJECT,
      issue: row,
      days: 7,
      now: NOW,
      fix: null,
      short: { share: 0.12, fixFirst: true },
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
const escaped = (text: string) => text.replace(/'/g, "&#x27;");
const link = new RegExp(
  `<a [^>]*data-finding-investigation="${THREAD}" href="${THREAD_HREF.replace(/[?]/g, "\\?")}">${INVESTIGATION_LINK}</a>`,
);

test("a checked agent finding shows its mark and See the investigation, which opens its thread", () => {
  assert.equal(investigationHref(PROJECT, THREAD), agentHref(PROJECT, THREAD));
  const shown = shownFinding(finding());
  assert.equal(shown?.agentThreadId, THREAD);
  const { top, details } = split(panel(plainRow(shown)));
  assert.ok(top.includes(escaped(AGENT_FINDING_MARK)), "the agent's mark above the fold");
  assert.match(top, link);
  assert.ok(details.includes(escaped(AGENT_FINDING_MARK)));
  assert.match(details, link);
  // A judge's finding keeps its own mark and has no link.
  const judged = panel(plainRow(shownFinding(finding({ source: "judge", threadId: null }))));
  assert.ok(judged.includes(escaped(FINDING_MARK)));
  assert.doesNotMatch(judged, /data-finding-investigation|See the investigation/);
});

test("the Panel keeps 3 blocks and 60 words before the fold for every kind of finding", () => {
  assert.equal(findingMarkWords({ agentThreadId: THREAD }), 11);
  assert.equal(findingMarkWords({}), 8);
  const overs: Partial<IssueFinding>[] = [
    {},
    { problem: LONG, cause: LONG, fix: { what: LONG, steps: [] } },
    { problem: LONG, fix: null },
    { cause: "Short.", fix: { what: LONG, steps: [] } },
  ];
  for (const source of [
    { source: "agent" as const, threadId: THREAD },
    { source: "judge" as const, threadId: null },
  ]) {
    for (const over of overs) {
      const { top } = split(panel(plainRow(shownFinding(finding({ ...source, ...over })))));
      assert.ok((top.match(/<section/g) ?? []).length <= 3, visibleText(top));
      assert.ok(words(top) <= 60, `${words(top)} words: ${visibleText(top)}`);
      assert.match(top, /17 of 20 sessions with it/);
    }
  }
});

const FOUND: FoundIssueRow = {
  id: "agent_found:p1",
  kind: "agent_found",
  subjectKey: "p1",
  title: "AGENT-FOUND title",
  problem: "AGENT-FOUND problem",
  group: "repeated_work",
  yes: 7,
  asked: 40,
  sessionIds: ["session-aaaaaaaaaaaaaaaa-1"],
  lastSeenAt: NOW,
  archivedAt: null,
  finding: null,
};
const foundList = (row: FoundIssueRow) =>
  render(createElement(FoundIssues, { projectId: PROJECT, rows: [row], days: 7, archive: true }), {
    pathname: PAGE,
  });

test("a found issue shows N of M runs, not counted in calls, and no cause or fix until it passes", () => {
  const html = foundList(FOUND);
  assert.match(html, /data-found-issue="p1"/);
  assert.match(html, /Found by Ratel&#x27;s agent in 7 of 40 runs/);
  assert.match(html, /Not counted in calls/);
  assert.match(html, /Hypothesis/);
  assert.match(html, /Repeated work|repeated/i);
  assert.doesNotMatch(html, /AGENT-WRITTEN|data-found-finding|data-finding-investigation/);

  const passed = foundList({ ...FOUND, finding: shownFinding(finding()) });
  assert.match(passed, /data-found-cause=""[^>]*>AGENT-WRITTEN cause/);
  assert.match(passed, /Fix: AGENT-WRITTEN fix/);
  assert.ok(passed.includes(escaped(AGENT_FINDING_MARK)));
  assert.match(passed, link);
  assert.doesNotMatch(passed, />Hypothesis</);

  const items = archivedIssueItems({
    session: [],
    health: [],
    found: [{ ...FOUND, archivedAt: NOW }],
  });
  assert.deepEqual(items[0]?.ref, {
    kind: "session_issue",
    issueKind: "agent_found",
    subjectKey: "p1",
  });
});

/** get_session_issues: the agent's work with the switch on, none of it with the switch off. */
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
    sessionIssueJudgeEnabled: async () => false,
    sessionIssueAgentEnabled: async () => on,
    loadSessionIssues: async (request) => {
      requests.push(request);
      return buildProblemsPage({
        projectId: request.projectId,
        query: request.query,
        analysis,
        ...(request.agentWork
          ? {
              findings: new Map([[first.id, finding()]]),
              found: [{ ...FOUND, finding: shownFinding(finding()) }],
            }
          : {}),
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
    data: (result as DispatchSuccess).data as {
      issues: { id: string; finding?: Record<string, unknown> }[];
      foundByAgent?: Record<string, unknown>[];
    },
    id: first.id,
  };
}

test("get_session_issues carries the agent's work with the switch on, and reads none with it off", async () => {
  const off = await readIssues(false);
  assert.equal(off.requests[0]!.agentWork, undefined);
  assert.doesNotMatch(
    JSON.stringify(off.data),
    /AGENT-WRITTEN|AGENT-FOUND|foundByAgent|investigation/,
  );

  const on = await readIssues(true);
  assert.equal(on.requests[0]!.agentWork, true);
  const issue = on.data.issues.find((one) => one.id === on.id);
  assert.equal(issue?.finding?.writtenBy, AGENT_FINDING_MARK);
  assert.deepEqual(issue?.finding?.investigation, {
    label: INVESTIGATION_LINK,
    threadId: THREAD,
    href: THREAD_HREF,
  });
  assert.equal(on.data.foundByAgent?.length, 1);
  assert.equal(on.data.foundByAgent?.[0]?.foundBy, "Found by Ratel's agent in 7 of 40 runs");
  assert.equal(on.data.foundByAgent?.[0]?.countedInCalls, false);
  assert.equal(on.data.foundByAgent?.[0]?.tier, "supported");
});
