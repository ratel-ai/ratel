import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildProblemsDemo, problemsDemoRows } from "@/lib/console/seed/problems-demo";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchResult, type DispatchSuccess, dispatchOperation } from "@/lib/mcp/dispatch";
import { buildRegistry } from "@/lib/mcp/registry";
import type { Organization } from "@/lib/platform/organizations";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { gainOf, healthScoreView } from "@/lib/readings/trace-signals/health-score";
import type { TraceSignalRow } from "@/lib/readings/trace-signals/schema";
import type { HealthPageModel, SignalView } from "@/lib/readings/trace-signals/view";
import type { IssueExamples } from "@/lib/views/health/issue-examples";
import { issueRows, issuesLine } from "@/lib/views/health/issue-rows";
import { pendingHealthModel } from "@/lib/views/health/page-model";
import type { PageStateInput } from "@/lib/views/health/page-state-load";
import { unavailableSelfCorrectionsCard } from "@/lib/views/health/self-corrections/card";
import type { SelfCorrectionsPageModel } from "@/lib/views/health/self-corrections/page-model";
import type { ProblemsPageRequest } from "@/lib/views/health/session-issues/page-load";
import { buildProblemsPage } from "@/lib/views/health/session-issues/page-model";
import { DEFAULT_PROBLEMS_QUERY } from "@/lib/views/health/session-issues/paths";
import { taskIssuesReportOf } from "@/lib/views/health/task-issues/test-support";
import { chainFolding } from "@/lib/views/health/workflows-view";
import { type HealthOperationDeps, healthOperations, rowAbout } from "./health";
import { shownOpenSignals } from "./loop/read";

/**
 * Agent health over MCP against injected reads: the page's plan cuts (issues,
 * window, example turns), the read never asking for work, the gate, and each
 * write emitting its event with surface "mcp".
 */
const PROJECT = "11111111-1111-4111-8111-111111111111";
const SIGNAL = "22222222-2222-4222-8222-222222222222";

const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "free" },
};

/**
 * Owned: upstream reads Free and Pro from its plan tables. This edition has no plans, so the
 * same limits arrive as `limitOverrides`, which the entitlements port still applies.
 */
const PLAN_LIMITS: Record<string, Record<string, number>> = {
  free: {
    matchQualityRunsPerMonth: 0,
    agentHealthSignalsShown: 3,
    agentHealthEvidenceTurns: 0,
    agentHealthWindowDays: 7,
  },
  plus: {
    matchQualityRunsPerMonth: 0,
    agentHealthEvidenceTurns: 3,
    agentHealthWindowDays: 30,
  },
  pro: { matchQualityRunsPerMonth: 4 },
};

const freeOrg = {
  id: "org-1",
  slug: "acme",
  plan: "free",
  subscriptionStatus: null,
  planOverride: null,
  limitOverrides: PLAN_LIMITS.free,
} as unknown as Organization;
const proOrg = {
  ...freeOrg,
  planOverride: "pro",
  limitOverrides: PLAN_LIMITS.pro,
} as unknown as Organization;

function signal(i: number, over: Partial<SignalView> = {}): SignalView {
  return {
    id: `${SIGNAL.slice(0, -1)}${i}`,
    kind: "latency_outlier",
    tier: "deterministic",
    status: "open",
    subject: {
      kind: "tool",
      key: "render_video",
      label: "render_video",
      chips: [{ id: "render_video", label: "render_video", entryKind: "tool" }],
    },
    claim: "render_video takes 12.4 s at the median.",
    claimSegments: [],
    figure: { value: 12_400, unit: "ms", display: "12.4 s", raw: "41 calls" },
    severity: 0.512345678,
    impact: 41,
    cost: "About 8 minutes of waiting this week.",
    n: 41,
    interval: null,
    fix: "Run it in the background.",
    fixRoute: "none",
    caveat: null,
    turnSourceMix: { declared: 41, inferred: 0, otlp: 0 },
    evidence: { chart: null, turns: [], totalTurns: 41 },
    firstSeenAt: "2026-10-20T00:00:00.000Z",
    lastSeenAt: "2026-10-30T00:00:00.000Z",
    ...over,
  };
}

function model(signals: SignalView[]): HealthPageModel {
  return {
    ...pendingHealthModel(7),
    turns: 400,
    computedAt: "2026-11-01T00:00:00.000Z",
    signals,
    dismissed: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        kind: "wait_heavy",
        toolId: "deploy",
        label: "Deploy",
      },
    ],
  };
}

const selfCorrections: SelfCorrectionsPageModel = {
  projectId: PROJECT,
  state: "ready",
  windowDays: 7,
  computedAt: "2026-11-01T00:00:00.000Z",
  filters: [],
  turns: 200,
  events: 12,
  stats: [{ label: "Per 100 turns", value: "6.0", hint: "" }],
  trend: null,
  byKind: [],
  byTool: [],
  withoutTool: 0,
  byTask: [],
  unplaced: { events: 0, turns: 0 },
  byTopic: null,
  phrases: {
    captured: false,
    top: [{ phrase: "let me try that again", kindLabel: "Apologized", events: 4, share: 0.3 }],
  },
  examples: [],
  fixes: [],
};

interface Calls {
  events: { name: string; context: unknown; properties: Record<string, unknown> }[];
  pageState: PageStateInput[];
  examples: number;
  dismissed: unknown[];
  drained: string[];
  scPage: unknown[];
}

function harness(
  over: Partial<HealthOperationDeps> = {},
  org: Organization = proOrg,
  caller: McpAuthContext = auth,
) {
  const calls: Calls = {
    events: [],
    pageState: [],
    examples: 0,
    dismissed: [],
    drained: [],
    scPage: [],
  };
  const deps: HealthOperationDeps = {
    getOrganization: async () => org,
    agentHealthEnabled: async () => true,
    loadHealthModel: async () => model([signal(1), signal(2), signal(3), signal(4), signal(5)]),
    listImports: async () => [],
    loadPageState: async (input) => {
      calls.pageState.push(input);
      return { kind: "ready" };
    },
    readIssueExamples: async () => {
      calls.examples += 1;
      return [];
    },
    setSignalDismissed: async (input) => {
      calls.dismissed.push(input);
      return { id: input.signalId, kind: "latency_outlier" };
    },
    requestHealthReading: async (_input, overrides = {}) => {
      await overrides.enqueueBuild?.(PROJECT, "manual");
      await overrides.trackServerEvent?.(
        "trace_signal_run_requested",
        { distinctId: "system:agent-health" },
        { trigger: "manual", source: "health_page" },
      );
      return true;
    },
    enqueueBuild: async () => ({ id: "job-build" }),
    enqueueAssignTopicsJob: async () => ({ id: "job-topics" }),
    scheduleProjectDrain: (projectId) => void calls.drained.push(projectId),
    loadSelfCorrectionsPage: async (request) => {
      calls.scPage.push(request);
      return selfCorrections;
    },
    loadSelfCorrectionsCard: async (projectId, windowDays) =>
      unavailableSelfCorrectionsCard(projectId, windowDays),
    sessionIssuesEnabled: async () => true,
    loadSessionIssues: async (request) => sessionIssuesPage(request),
    trackServerEvent: async (name, context, properties = {}) =>
      void calls.events.push({ name, context, properties }),
    now: () => new Date("2026-11-05T00:00:00.000Z"),
    lastTopicReadingActivity: async () => null,
    contentOptIn: async () => true,
    ...over,
  };
  const run = (id: string, params: Record<string, unknown> = {}, forView = false) =>
    dispatchOperation(
      id,
      { projectId: PROJECT, ...params },
      {
        contentOptIn: async () => true,
        registry: buildRegistry(healthOperations(deps)),
        auth: caller,
        ...(forView ? { forView } : {}),
      },
    );
  return { run, calls };
}

function data<T>(result: DispatchResult): T {
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as DispatchSuccess).data as T;
}

test("get_agent_health returns the page's summary and never asks for a reading", async () => {
  const { run, calls } = harness();
  const out = data<{
    windowDays: number;
    openIssueCount: number;
    issues: { id: string; title: string; severity: number; hideable: boolean }[];
    hiddenIssues: { id: string }[];
    state: { kind: string };
    imports: unknown[];
  }>(await run("get_agent_health", { windowDays: 30 }));

  assert.equal(out.windowDays, 30);
  assert.equal(out.openIssueCount, 5);
  assert.equal(out.issues.length, 5);
  assert.equal(out.issues[0]!.severity, 0.5123);
  assert.equal(out.issues[0]!.hideable, true);
  assert.equal(out.hiddenIssues.length, 1);
  assert.equal(out.state.kind, "ready");
  assert.deepEqual(out.imports, []);
  assert.equal(calls.pageState[0]!.readOnly, true);
});

test("get_agent_health reads one agent or one MCP server when asked, and the whole project otherwise", async () => {
  const sources: unknown[] = [];
  const { run } = harness({
    loadHealthModel: async (_projectId, _windowDays, _limits, _profile, _range, source) => {
      sources.push(source);
      return model([signal(1)]);
    },
  });

  const whole = data<{ source?: unknown }>(await run("get_agent_health", {}));
  const server = data<{ source?: unknown }>(
    await run("get_agent_health", { mcpServer: "ratel-mcp" }),
  );
  await run("get_agent_health", { agentKey: "planner" });

  assert.deepEqual(sources, [undefined, { mcpServer: "ratel-mcp" }, { agentKey: "planner" }]);
  assert.equal(whole.source, undefined);
  assert.deepEqual(server.source, { mcpServer: "ratel-mcp" });
});

test("get_agent_health says what each turn shape means, so an aborted run reads as one", async () => {
  const aborted = {
    shape: "otel_aborted" as const,
    label: "Aborted",
    description: "The last model call was cut off, so the agent gave no answer.",
    count: 12,
    share: 0.03,
  };
  const { run } = harness({ loadHealthModel: async () => ({ ...model([]), shapes: [aborted] }) });
  const out = data<{ shapes: unknown[] }>(await run("get_agent_health", {}));
  assert.deepEqual(out.shapes, [aborted]);
});

test("get_agent_health cuts issues and the window to the plan, as the page does", async () => {
  const { run } = harness({}, freeOrg);
  const result = await run("get_agent_health", { windowDays: 90 });
  const out = data<{
    windowDays: number;
    requestedWindowDays: number;
    issues: unknown[];
    lockedIssueCount: number;
    openIssueCount: number;
    windowOptions: number[];
  }>(result);

  assert.equal(out.windowDays, 7);
  assert.equal(out.requestedWindowDays, 90);
  assert.deepEqual(out.windowOptions, [7]);
  assert.equal(out.issues.length, 3);
  assert.equal(out.lockedIssueCount, 2);
  assert.equal(out.openIssueCount, 5);
});

test("get_agent_health's Health score and per-issue points go to the view only", async () => {
  const signals = [signal(1, { kind: "error_loop", severity: 0.5 }), signal(2, { severity: 0.2 })];
  const score = healthScoreView(
    signals.map((item) => ({ id: item.id, kind: item.kind, severity: item.severity, turns: 120 })),
    400,
    [{ version: 2, value: 70 }],
  );
  const loaded = { ...model(signals), score };
  type View = {
    kind: string;
    score: { value: number; band: string; change: number | null; topGain: number } | null;
    points: Record<string, number>;
    rows: { key: string; kind: string; memberIds: string[]; points: number | null }[];
    line: string;
  };

  const on = harness({ loadHealthModel: async () => loaded });
  const forView = (await on.run("get_agent_health", {}, true)) as DispatchSuccess;
  const view = forView.view as unknown as View;
  assert.equal(view.kind, "health_score");
  assert.equal(view.score!.value, score.value);
  assert.equal(view.score!.band, score.band);
  assert.equal(view.score!.change, score.value - 70);
  assert.equal("parts" in view.score!, false);
  assert.ok(
    view.points[signals[0]!.id]! > view.points[signals[1]!.id]!,
    "the failing issue is worth more",
  );

  // The agent's result is main's: no score, no points.
  const agent = (await on.run("get_agent_health", {})) as DispatchSuccess;
  assert.equal(agent.view, undefined);
  assert.deepEqual(forView.data, agent.data);
  const out = agent.data as { score?: unknown; issues: Record<string, unknown>[] };
  assert.equal("score" in out, false);
  assert.ok(out.issues.every((issue) => !("points" in issue)));

  const unscored = harness({ loadHealthModel: async () => ({ ...loaded, score: null }) });
  const bare = ((await unscored.run("get_agent_health", {}, true)) as DispatchSuccess)
    .view as unknown as View;
  assert.equal(bare.score, null, "no score yet");
  assert.deepEqual(bare.points, {});
  assert.ok(
    bare.rows.length > 0 && bare.rows.every((item) => item.points === null),
    "the rows still go, worth no points",
  );
});

test("get_agent_health's view has no score and no rows while the page shows no reading", async () => {
  // A reading of an earlier window still holds a score and open issues; the page shows its state.
  const signals = [signal(1, { kind: "error_loop", severity: 0.5 })];
  const score = healthScoreView(
    signals.map((item) => ({ id: item.id, kind: item.kind, severity: item.severity, turns: 0 })),
    0,
    [{ version: 2, value: 78 }],
  );
  type View = {
    score: unknown;
    points: Record<string, number>;
    rows: unknown[];
    line: string;
    early: boolean;
  };
  const viewOf = async (over: Partial<HealthOperationDeps>) =>
    ((await harness(over).run("get_agent_health", {}, true)) as DispatchSuccess)
      .view as unknown as View;

  const outside = await viewOf({
    loadHealthModel: async () => ({ ...model(signals), turns: 0, score }),
    loadPageState: async () => ({
      kind: "outside_window",
      turns: 56,
      imported: false,
      firstDay: "2026-11-25",
      lastDay: "2026-11-25",
      suggestion: { days: 30, plan: "growth" },
    }),
  });
  assert.equal(outside.score, null);
  assert.deepEqual(outside.points, {});
  assert.deepEqual(outside.rows, []);
  assert.equal(outside.early, false);
  assert.match(outside.line, /^No runs in the last 7\sdays\. Your 56 turns/);

  // Without a decided state, the page's own fallback: no turns is nothing yet.
  const undecided = await viewOf({
    loadHealthModel: async () => ({ ...model(signals), turns: 0, score }),
    loadPageState: async () => null,
  });
  assert.equal(undecided.score, null);
  assert.deepEqual(undecided.rows, []);
});

test("get_agent_health's view carries the page's rows: one per kind, worth what fixing all of it wins back", async () => {
  // Three slow tools and one failing tool: two rows on the page, not four.
  const signals = [
    signal(1, { kind: "latency_outlier", severity: 0.3 }),
    signal(2, { kind: "latency_outlier", severity: 0.25 }),
    signal(3, { kind: "latency_outlier", severity: 0.2 }),
    signal(4, { kind: "error_loop", severity: 0.5 }),
  ];
  const score = healthScoreView(
    signals.map((item) => ({ id: item.id, kind: item.kind, severity: item.severity, turns: 150 })),
    400,
    [],
  );
  const loaded = { ...model(signals), score };
  const { run } = harness({ loadHealthModel: async () => loaded });
  const result = (await run("get_agent_health", {}, true)) as DispatchSuccess;
  const view = result.view as unknown as {
    rows: { kind: string; memberIds: string[]; points: number | null; title: string }[];
    points: Record<string, number>;
    line: string;
  };

  // The same rows the page builds from the same model.
  const page = issueRows({
    projectId: PROJECT,
    signals,
    tooEarly: [],
    folding: chainFolding(loaded.workflows),
    tasks: [],
    fixes: null,
    score,
  });
  assert.deepEqual(
    view.rows.map((item) => [item.kind, item.title, item.memberIds, item.points]),
    page.map((item) => [item.kind, item.title, item.memberIds, item.points ?? null]),
  );
  assert.equal(view.rows.length, 2);
  const slow = view.rows.find((item) => item.kind === "latency_outlier")!;
  assert.deepEqual(
    slow.memberIds,
    signals.slice(0, 3).map((item) => item.id),
    "worst first",
  );
  assert.equal(
    slow.points,
    gainOf(score, slow.memberIds),
    "a row is worth all of its issues together",
  );
  assert.ok(
    slow.points! >= Math.max(...slow.memberIds.map((id) => view.points[id]!)),
    "never less than one of them alone",
  );
  assert.equal(view.line, issuesLine(page, signals));

  // An early reading is marked for the view, as the page marks it.
  assert.equal((result.view as unknown as { early: boolean; progress: unknown }).early, false);
  const progress = { read: 40, total: 400, percent: 10 };
  const early = harness({
    loadHealthModel: async () => ({
      ...loaded,
      earlyReading: true as const,
      earlyProgress: progress,
    }),
  });
  const earlyView = ((await early.run("get_agent_health", {}, true)) as DispatchSuccess)
    .view as unknown as { early: boolean; progress: unknown };
  assert.equal(earlyView.early, true);
  assert.deepEqual(earlyView.progress, progress);

  // A limit cuts the agent's issues, never the page's rows.
  const cut = (await run("get_agent_health", { limit: 1 }, true)) as DispatchSuccess;
  assert.equal((cut.data as { issues: unknown[] }).issues.length, 1);
  assert.equal((cut.view as unknown as { rows: unknown[] }).rows.length, 2);
});

test("a reading that failed to load reads as unavailable, not as an empty project", async () => {
  const { run, calls } = harness({ loadHealthModel: async () => null });
  data(await run("get_agent_health", {}));
  assert.equal(calls.pageState[0]!.modelUnavailable, true);
});

test("get_agent_health says how many runs its reading read, and warns when they are few", async () => {
  const coverage = {
    readAt: "2026-11-01T00:00:00.000Z",
    windowDays: 30,
    runsRead: 55,
    runsInWindow: 30_000,
    low: true,
  };
  const read = async (low: boolean) => {
    const { run } = harness({
      loadHealthModel: async () => ({ ...model([signal(1)]), coverage: { ...coverage, low } }),
    });
    const result = await run("get_agent_health", {});
    assert.deepEqual(data<{ coverage: unknown }>(result).coverage, { ...coverage, low });
    return result.ok ? (result.hint ?? "") : "";
  };
  assert.match(await read(true), /55 of the 30,000 runs in the last 30 days/);
  assert.doesNotMatch(await read(false), /30,000/);
});

test("get_agent_health limits the issue list and marks it truncated", async () => {
  const { run } = harness();
  const result = await run("get_agent_health", { limit: 2 });
  assert.equal(data<{ issues: unknown[] }>(result).issues.length, 2);
  assert.equal(result.ok && result.truncated, true);
});

test("Agent health off for the project refuses as forbidden", async () => {
  const { run } = harness({ agentHealthEnabled: async () => false });
  const result = await run("get_agent_health", {});
  assert.equal(result.ok === false && result.error, "forbidden");
  assert.equal(result.ok === false && result.reason, "agent_health_off");
});

test("list_issue_examples on a plan without examples reads nothing", async () => {
  const { run, calls } = harness({}, freeOrg);
  const out = data<{ locked: boolean; examples: unknown[] }>(
    await run("list_issue_examples", { issueIds: [SIGNAL] }),
  );
  assert.equal(out.locked, true);
  assert.equal(calls.examples, 0);
});

test("list_issue_examples cuts a captured search short and passes the plan's limits", async () => {
  let limits: unknown = null;
  const example: IssueExamples = {
    id: SIGNAL,
    total: 9,
    turns: [
      {
        turnId: "turn-1",
        traceId: "trace-1",
        startedAt: "2026-11-01T00:00:00.000Z",
        turnSource: "declared",
        steps: [
          { kind: "search", query: { state: "captured", text: "x".repeat(500) }, listed: 10 },
          {
            kind: "invoke",
            toolId: "render_video",
            pickedRank: 2,
            outcome: "ok",
            tookMs: 12_000,
            flag: { label: "slow" },
          },
        ],
      },
    ],
  };
  const { run } = harness({
    readIssueExamples: async (_projectId, _ids, value) => {
      limits = value;
      return [example];
    },
  });
  const result = await run("list_issue_examples", { issueIds: [SIGNAL] });
  const out = data<{
    examples: { turns: { steps: { query?: string; flag: string | null }[]; href: string }[] }[];
  }>(result);
  const steps = out.examples[0]!.turns[0]!.steps;

  assert.deepEqual(limits, { perIssue: 6, shown: Infinity });
  assert.equal(steps[0]!.query!.length, 201);
  assert.equal(steps[1]!.flag, "slow");
  assert.equal(result.ok && result.truncated, true);
});

test("set_health_signal_hidden hides as the key's actor and emits its event with surface mcp", async () => {
  const { run, calls } = harness();
  const out = data<{ hidden: boolean }>(
    await run("set_health_signal_hidden", { signalId: SIGNAL, hidden: true }),
  );

  assert.equal(out.hidden, true);
  assert.deepEqual(calls.dismissed[0], {
    projectId: PROJECT,
    signalId: SIGNAL,
    kinds: ["latency_outlier", "wait_heavy"],
    dismissed: true,
    by: `project:${PROJECT}`,
  });
  assert.equal(calls.events[0]!.name, "health_signal_dismissed");
  assert.equal(calls.events[0]!.properties.surface, "mcp");
  assert.equal(calls.events[0]!.properties.reason, "slow_by_design");
});

test("showing an issue again emits health_signal_restored", async () => {
  const { run, calls } = harness();
  data(await run("set_health_signal_hidden", { signalId: SIGNAL, hidden: false }));
  assert.equal(calls.events[0]!.name, "health_signal_restored");
  assert.equal(calls.events[0]!.properties.surface, "mcp");
});

test("an issue that cannot be hidden is not found, and nothing is emitted", async () => {
  const { run, calls } = harness({ setSignalDismissed: async () => null });
  const result = await run("set_health_signal_hidden", { signalId: SIGNAL, hidden: true });
  assert.equal(result.ok === false && result.error, "not_found");
  assert.equal(calls.events.length, 0);
});

test("request_analysis for health returns the build's job id and re-attributes its event to MCP", async () => {
  const { run, calls } = harness();
  const out = data<{ queued: boolean; jobId: string }>(
    await run("request_analysis", { what: "health" }),
  );

  assert.equal(out.queued, true);
  assert.equal(out.jobId, "job-build");
  assert.equal(calls.events[0]!.name, "trace_signal_run_requested");
  assert.equal(calls.events[0]!.properties.surface, "mcp");
  assert.equal(calls.events[0]!.properties.source, "mcp");
  assert.deepEqual(calls.events[0]!.context, { projectId: PROJECT, orgId: "org-1" });
});

test("request_analysis for health inside the cooldown says so and queues nothing", async () => {
  const { run } = harness({ requestHealthReading: async () => false });
  const out = data<{ queued: boolean; reason: string; retryAfterSeconds: number }>(
    await run("request_analysis", { what: "health" }),
  );
  assert.equal(out.queued, false);
  assert.equal(out.reason, "cooldown");
  assert.equal(out.retryAfterSeconds, 600);
});

test("request_analysis for health reports a failed enqueue as an error", async () => {
  const { run } = harness({
    enqueueBuild: async () => {
      throw new Error("db down");
    },
    requestHealthReading: async (_input, overrides = {}) => {
      try {
        await overrides.enqueueBuild?.(PROJECT, "manual");
        return true;
      } catch {
        return false;
      }
    },
  });
  const result = await run("request_analysis", { what: "health" });
  assert.equal(result.ok === false && result.error, "internal");
});

test("request_analysis for intents queues a reading, drains, and emits topic_run_requested", async () => {
  const { run, calls } = harness();
  const out = data<{ jobId: string; coalesced: boolean }>(
    await run("request_analysis", { what: "intents" }),
  );
  assert.equal(out.jobId, "job-topics");
  assert.equal(out.coalesced, false);
  assert.deepEqual(calls.drained, [PROJECT]);
  assert.equal(calls.events[0]!.name, "topic_run_requested");
  assert.equal(calls.events[0]!.properties.surface, "mcp");
});

test("get_self_corrections passes filters through and hides phrases the console would not show", async () => {
  const { run, calls } = harness({}, freeOrg);
  const out = data<{ phrases: unknown; events: number; requestedWindowDays: number }>(
    await run("get_self_corrections", { windowDays: 30, tool: "render_video", intent: "topic-1" }),
  );
  assert.deepEqual(calls.scPage[0], {
    projectId: PROJECT,
    windowDays: 7,
    filters: { tool: "render_video", task: null, topic: "topic-1" },
  });
  assert.equal(out.phrases, null);
  assert.equal(out.events, 12);
  assert.equal(out.requestedWindowDays, 30);
});

test("get_self_corrections shows captured phrases, cut short", async () => {
  const captured = {
    ...selfCorrections,
    phrases: {
      captured: true,
      top: [{ phrase: "y".repeat(300), kindLabel: "Apologized", events: 4, share: 0.3 }],
    },
  };
  const { run } = harness({ loadSelfCorrectionsPage: async () => captured });
  const result = await run("get_self_corrections", {});
  const out = data<{ phrases: { phrase: string }[] }>(result);
  assert.equal(out.phrases[0]!.phrase.length, 121);
  assert.equal(result.ok && result.truncated, true);
});

/* - list_insights' plan cut (loop/read.ts) ----------------------------------- */

function row(i: number, kind = "latency_outlier"): TraceSignalRow {
  return {
    id: `${SIGNAL.slice(0, -1)}${i}`,
    kind,
    subjectKind: "tool",
    subjectKey: "render_video",
    subject: {},
    tier: "deterministic",
    status: "open",
    severity: 0.5,
    impact: 1,
    n: 1,
    metrics: {},
    evidence: {},
    firstSeenAt: new Date("2026-10-20T00:00:00.000Z"),
    lastSeenAt: new Date("2026-10-30T00:00:00.000Z"),
  } as unknown as TraceSignalRow;
}

test("list_insights shows no more issues than Agent health does on the plan", async () => {
  const rows = [row(1, "not_a_kind"), row(2), row(3), row(4), row(5), row(6)];
  const free = await shownOpenSignals(PROJECT, {
    getOrganization: async () => freeOrg,
    enabled: async () => true,
    listOpen: async () => rows,
  });
  const pro = await shownOpenSignals(PROJECT, {
    getOrganization: async () => proOrg,
    enabled: async () => true,
    listOpen: async () => rows,
  });
  const off = await shownOpenSignals(PROJECT, {
    getOrganization: async () => proOrg,
    enabled: async () => false,
    listOpen: async () => rows,
  });

  // The row the page cannot put in words is left out before the cut, as on the page.
  assert.deepEqual(
    free.map((r) => r.id.slice(-1)),
    ["2", "3", "4"],
  );
  assert.equal(pro.length, 5);
  assert.equal(off.length, 0);
});

/* - captured text: search words and the agent's phrases ---------------------- */

const OAUTH: McpAuthContext = {
  kind: "oauth",
  externalUserId: "user_abc",
  userId: "u-1",
  memberships: [
    {
      organizationId: "org-1",
      role: "member",
      organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
    },
  ],
};

const CONTENT_CASES = [
  { name: "an API key with the content opt-in off", caller: auth, optIn: false, sees: false },
  { name: "an API key with the content opt-in on", caller: auth, optIn: true, sees: true },
  { name: "a signed-in member, whatever the opt-in", caller: OAUTH, optIn: false, sees: true },
] as const;

const capturedCorrections: SelfCorrectionsPageModel = {
  ...selfCorrections,
  phrases: {
    captured: true,
    top: [{ phrase: "sorry, let me fix that", kindLabel: "Apologized", events: 4, share: 0.3 }],
  },
  examples: [
    {
      id: "ex-1",
      kindLabel: "Apologized",
      phrase: "sorry, let me fix that",
      hasText: true,
      summary: "The agent said “sorry, let me fix that”.",
      context: "After Render video",
      occurredAt: "2026-11-01T00:00:00.000Z",
      traceHref: `/project/${PROJECT}/traces/trace-1`,
    },
  ],
};

const searchExample: IssueExamples = {
  id: SIGNAL,
  total: 1,
  turns: [
    {
      turnId: "turn-1",
      traceId: "trace-1",
      startedAt: "2026-11-01T00:00:00.000Z",
      turnSource: "declared",
      steps: [
        { kind: "search", query: { state: "captured", text: "refund my order 1234" }, listed: 10 },
        {
          kind: "invoke",
          toolId: "render_video",
          pickedRank: 2,
          outcome: "ok",
          tookMs: 12_000,
          flag: { label: "slow" },
        },
      ],
    },
  ],
};

for (const { name, caller, optIn, sees } of CONTENT_CASES) {
  test(`health: captured text for ${name} is ${sees ? "returned" : "withheld"}`, async () => {
    const { run } = harness(
      {
        contentOptIn: async () => optIn,
        loadSelfCorrectionsPage: async () => capturedCorrections,
        readIssueExamples: async () => [searchExample],
      },
      proOrg,
      caller,
    );
    const corrections = await run("get_self_corrections", {});
    const examples = await run("list_issue_examples", { issueIds: [SIGNAL] });
    const sc = data<{
      phrases: { phrase: string }[] | null;
      examples: { phrase: string | null; summary: string; context: string }[];
      events: number;
      contentWithheld?: true;
    }>(corrections);
    const ex = data<{
      examples: {
        turns: { steps: { query?: string | null; queryState?: string; flag: string | null }[] }[];
      }[];
      contentWithheld?: true;
    }>(examples);
    const steps = ex.examples[0]!.turns[0]!.steps;

    assert.equal(sc.events, 12, "the counts stay");
    assert.equal(sc.examples[0]!.context, "After Render video");
    assert.equal(steps[0]!.queryState, "captured");
    assert.equal(steps[1]!.flag, "slow");
    if (sees) {
      assert.deepEqual(
        sc.phrases?.map((row) => row.phrase),
        ["sorry, let me fix that"],
      );
      assert.equal(sc.examples[0]!.phrase, "sorry, let me fix that");
      assert.match(sc.examples[0]!.summary, /sorry, let me fix that/);
      assert.equal(steps[0]!.query, "refund my order 1234");
      assert.equal(sc.contentWithheld, undefined);
      assert.equal(ex.contentWithheld, undefined);
    } else {
      assert.equal(sc.phrases, null);
      assert.equal(sc.examples[0]!.phrase, null);
      assert.equal(
        sc.examples[0]!.summary,
        "The agent corrected itself.",
        "the summary does not quote the phrase either",
      );
      assert.equal(steps[0]!.query, null);
      assert.equal(sc.contentWithheld, true);
      assert.equal(ex.contentWithheld, true);
      for (const result of [corrections, examples])
        assert.match(result.ok ? (result.hint ?? "") : "", /signed-in members/);
    }
  });
}

/* - request_analysis for intents: the cooldown ------------------------------- */

test("request_analysis for intents inside the cooldown queues nothing and says when to retry", async () => {
  const since: Date[] = [];
  const { run, calls } = harness({
    // A reading finished four minutes before "now" (2026-11-05T00:00:00Z).
    lastTopicReadingActivity: async (_projectId, from) => {
      since.push(from);
      return new Date("2026-11-04T23:56:00.000Z");
    },
    enqueueAssignTopicsJob: async () => {
      throw new Error("must not enqueue inside the cooldown");
    },
  });
  const out = data<{ queued: boolean; reason: string; retryAfterSeconds: number }>(
    await run("request_analysis", { what: "intents" }),
  );

  assert.equal(out.queued, false);
  assert.equal(out.reason, "cooldown");
  assert.equal(out.retryAfterSeconds, 360);
  assert.equal(since[0]!.toISOString(), "2026-11-04T23:50:00.000Z", "it looks back ten minutes");
  assert.deepEqual(calls.drained, []);
  assert.equal(calls.events.length, 0);
});

test("request_analysis for intents after the cooldown queues as before", async () => {
  const { run, calls } = harness({ lastTopicReadingActivity: async () => null });
  const out = data<{ queued: boolean; jobId: string }>(
    await run("request_analysis", { what: "intents" }),
  );
  assert.equal(out.queued, true);
  assert.equal(out.jobId, "job-topics");
  assert.deepEqual(calls.drained, [PROJECT]);
});

test("get_agent_health names an import's source as the edition labels it", async () => {
  const { run } = harness({
    loadPageState: async () => ({ kind: "imported_no_tools", runs: 2, source: "langsmith" }),
    importSourceLabels: async () => ({ langsmith: "LangSmith" }),
  });
  const out = data<{ state: { title: string; body: string } }>(
    await run("get_agent_health", { windowDays: 30 }),
  );
  assert.match(out.state.body, /imported from LangSmith called one/);
});

test("without an edition's labels, an import's source is its id, capitalized", async () => {
  const { run } = harness({
    loadPageState: async () => ({ kind: "imported_no_tools", runs: 2, source: "langsmith" }),
  });
  const out = data<{ state: { body: string } }>(await run("get_agent_health", { windowDays: 30 }));
  assert.match(out.state.body, /imported from Langsmith called one/);
});

test("a row says what it is about: a count, its tools and how many more, or its scope", () => {
  const tools = (shown: string[][], more = 0, count: string | null = null) => ({
    shown,
    more,
    count,
  });
  assert.equal(rowAbout({ tools: tools([["x"], ["y"]], 1), scope: null }), "x, y +1");
  assert.equal(
    rowAbout({ tools: tools([["get_order", "get_order_status"]]), scope: null }),
    "get_order → get_order_status",
  );
  assert.equal(rowAbout({ tools: tools([], 0, "18 tools"), scope: null }), "18 tools");
  assert.equal(rowAbout({ tools: tools([]), scope: "Whole project" }), "Whole project");
  assert.equal(rowAbout({ tools: tools([]), scope: null }), null);
});

/** The Session issues page over the demo's reading, as the page's own read builds it. */
function sessionIssuesPage(request: ProblemsPageRequest) {
  const anchor = Date.UTC(2026, 10, 9, 12);
  const analysis = analyzeProblems(
    problemsDemoRows(buildProblemsDemo({ anchorMs: anchor }).events),
    {
      thresholds: resolveProblemThresholds({}),
      windowMs: 14 * 86_400_000,
      requireEvidence: true,
    },
  );
  return buildProblemsPage({ projectId: request.projectId, query: request.query, analysis });
}

interface SessionIssuesOut {
  state: string;
  windowDays: number;
  issueCount: number;
  totals: { sessions: number; sessionsWithIssues: number };
  groups: { group: string; label: string; count: number }[];
  issues: {
    id: string;
    kind: string;
    label: string;
    group: string;
    severity: string;
    sessions: number;
    summary?: string;
    evidence?: { cause: string };
    wasteShare: number | null;
  }[];
  href: string;
  contentWithheld?: true;
}

test("get_session_issues is the Session issues page: its issues by group, each with its evidence", async () => {
  const { run } = harness();
  const out = data<SessionIssuesOut>(await run("get_session_issues", { windowDays: 30 }));
  assert.equal(out.state, "ready");
  assert.equal(out.windowDays, 30);
  assert.ok(out.issueCount > 0);
  assert.equal(out.issues.length, out.issueCount);
  assert.ok(out.totals.sessions >= out.totals.sessionsWithIssues);
  assert.equal(
    out.groups.reduce((total, one) => total + one.count, 0),
    out.issueCount,
  );
  for (const issue of out.issues) {
    assert.ok(issue.label.length > 0 && issue.group.length > 0, issue.id);
    assert.ok(issue.summary && issue.evidence?.cause, `${issue.id} carries its evidence`);
  }
  assert.equal(out.href, `/project/${PROJECT}/health/session-issues?days=30`);
  assert.equal(out.contentWithheld, undefined);
});

test("with Agent health's one list on, get_session_issues links to Agent health, not the list that is gone", async () => {
  const { run } = harness({ healthOneIssueListEnabled: async () => true });
  const out = data<SessionIssuesOut>(await run("get_session_issues", { windowDays: 30 }));
  assert.equal(out.href, `/project/${PROJECT}/health?days=30`);
});

test("get_session_issues narrows to one group and caps its rows", async () => {
  const { run } = harness();
  const all = data<SessionIssuesOut>(await run("get_session_issues", {}));
  const group = all.groups[0]!.group;
  const one = data<SessionIssuesOut>(await run("get_session_issues", { group }));
  assert.equal(one.issues.length, all.groups[0]!.count);
  assert.ok(one.issues.every((issue) => issue.group === group));
  const capped = await run("get_session_issues", { limit: 1 });
  assert.equal(data<SessionIssuesOut>(capped).issues.length, 1);
  assert.equal(capped.ok && capped.truncated, true);
});

test("get_session_issues leaves out the text read from errors when captured content is withheld", async () => {
  const { run } = harness({ contentOptIn: async () => false });
  const out = data<SessionIssuesOut>(await run("get_session_issues", {}));
  assert.equal(out.contentWithheld, true);
  for (const issue of out.issues) {
    assert.equal(issue.summary, undefined);
    assert.equal(issue.evidence, undefined);
    assert.ok(issue.label.length > 0);
  }
});

test("get_session_issues reads the list where issues happened once, and matches it as Agent health does", async () => {
  const pages: unknown[] = [];
  const asked: unknown[] = [];
  const over: Partial<HealthOperationDeps> = {
    taskIssuesEnabled: async () => true,
    loadSessionIssues: async (request) => {
      pages.push(request.whereabouts ?? false);
      return sessionIssuesPage(request);
    },
    loadTaskIssues: async (request) => {
      asked.push([request.windowDays, request.mayRead, request.page !== undefined]);
      return null;
    },
  };
  await harness(over).run("get_session_issues", { windowDays: 30 });
  await harness({ ...over, contentOptIn: async () => false }).run("get_session_issues", {});
  // One group, or a list the judge changed, is not Agent health's list: it is read apart.
  await harness(over).run("get_session_issues", { group: "errors" });
  await harness({ ...over, sessionIssueJudgeEnabled: async () => true }).run(
    "get_session_issues",
    {},
  );
  assert.deepEqual(pages, [true, true, false, false]);
  assert.deepEqual(asked, [
    [30, true, true],
    [7, false, true],
    [7, true, false],
    [7, true, false],
  ]);
  // Not read: nothing of the tasks is in the answer.
  const out = data<Record<string, unknown>>(await harness(over).run("get_session_issues", {}));
  assert.equal(out.missingAbilities, undefined);
  assert.equal(out.tasks, undefined);
});

test("get_session_issues tells apart an error only the tasks list, with what it does to them", async () => {
  const report = taskIssuesReportOf([
    { issue: "error_group:track|boom", result: "completed_after_friction", count: 6 },
  ]);
  const { run } = harness({
    taskIssuesEnabled: async () => true,
    loadTaskIssues: async () => ({
      ...report,
      issues: report.issues.map((one) => ({ ...one, calls: 6, occurrences: 6, lastSeenAt: 0 })),
    }),
  });
  const out = data<{
    issues: { id: string }[];
    errorsBehindTasks?: { id: string; taskImpact?: { slowedDown: number } }[];
  }>(await run("get_session_issues", {}));
  assert.deepEqual(
    out.errorsBehindTasks?.map((one) => [one.id, one.taskImpact?.slowedDown]),
    [["error_group:track|boom", 6]],
  );
  assert.ok(!out.issues.some(({ id }) => id === "error_group:track|boom"));
});

test("Session issues off for the organization refuses as forbidden and reads nothing", async () => {
  let read = 0;
  const { run } = harness({
    sessionIssuesEnabled: async () => false,
    loadSessionIssues: async (request) => {
      read += 1;
      return sessionIssuesPage(request);
    },
  });
  const result = await run("get_session_issues", {});
  assert.equal(result.ok === false && result.error, "forbidden");
  assert.equal(result.ok === false && result.reason, "session_issues_off");
  assert.equal(read, 0);
});

// RP-1800: the figures name the window they read.
const BASIS = {
  window: { since: "2026-10-29T00:00:00.000Z", until: "2026-11-05T00:00:00.000Z" },
  turnsScanned: 155,
  computedAt: "2026-11-05T00:00:00.000Z",
};

test("get_agent_health: the window, turnsScanned and computedAt with each figure", async () => {
  const loaded = { ...model([signal(1), signal(2)]), figureBasis: BASIS };
  const { run } = harness({ loadHealthModel: async () => loaded });
  const out = data<{
    window: unknown;
    turnsScanned: number;
    issues: { basis: unknown }[];
    tiles: { basis: unknown }[];
  }>(await run("get_agent_health", {}));
  assert.deepEqual(out.window, BASIS.window);
  assert.equal(out.turnsScanned, 155);
  assert.ok(out.issues.length > 0);
  for (const issue of out.issues) assert.deepEqual(issue.basis, BASIS);
  for (const tile of out.tiles) assert.deepEqual(tile.basis, BASIS);
});

test("get_agent_health passes since and until to the reading, never wider than the plan", async () => {
  const ranges: unknown[] = [];
  const { run } = harness({
    loadHealthModel: async (_p, _d, _l, _profile, range) => {
      ranges.push(range);
      return model([]);
    },
  });
  await run("get_agent_health", {
    since: "2026-10-20T00:00:00.000Z",
    until: "2026-10-27T00:00:00.000Z",
  });
  await run("get_agent_health", {});
  assert.deepEqual(ranges, [
    { since: new Date("2026-10-20T00:00:00.000Z"), until: new Date("2026-10-27T00:00:00.000Z") },
    undefined,
  ]);
});

test("get_agent_health of a model with no basis: no window, no basis", async () => {
  const { run } = harness();
  const out = data<Record<string, unknown> & { issues: object[]; tiles: object[] }>(
    await run("get_agent_health", {}),
  );
  assert.equal("window" in out, false);
  assert.equal("turnsScanned" in out, false);
  assert.ok(out.issues.every((issue) => !("basis" in issue)));
  assert.ok(out.tiles.every((tile) => !("basis" in tile)));
});

// RP-1802: a failed or held history import is an issue the customer sees.
test("get_agent_health lists a failed import as an import issue with its days, and says so in the hint", async () => {
  const failed = {
    id: "imp-1",
    source: "langfuse",
    status: "failed" as const,
    label: "Production",
    windowDays: 30,
    itemsRead: 0,
    runsImported: 0,
    truncated: false,
    failure: "auth",
    failureDetail: null,
    startedAt: "2026-11-20T10:00:00.000Z",
    finishedAt: "2026-11-20T10:01:00.000Z",
    relay: false,
  };
  const { run } = harness({
    listImports: async () => [failed],
    importSourceLabels: async () => ({ langfuse: "Langfuse" }),
  });
  const result = (await run("get_agent_health", {})) as DispatchSuccess;
  const out = data<{ importIssues: { importId: string; window: unknown; claim: string }[] }>(
    result,
  );
  assert.equal(out.importIssues.length, 1);
  assert.equal(out.importIssues[0]?.importId, "imp-1");
  assert.deepEqual(out.importIssues[0]?.window, {
    since: "2026-10-21T10:00:00.000Z",
    until: "2026-11-20T10:00:00.000Z",
  });
  assert.match(String(result.hint), /The Langfuse import of Oct 21 to Nov 20, 2026 failed\./);

  const done = harness({
    listImports: async () => [
      failed,
      {
        ...failed,
        id: "imp-2",
        status: "completed" as const,
        startedAt: "2026-11-21T10:00:00.000Z",
      },
    ],
  });
  assert.deepEqual(
    data<{ importIssues: unknown[] }>(await done.run("get_agent_health", {})).importIssues,
    [],
  );

  const unread = harness({ listImports: async () => null });
  assert.equal(
    data<{ importIssues: unknown }>(await unread.run("get_agent_health", {})).importIssues,
    null,
  );
});

// RP-1819: the flag-off golden scenario. A failed import, a source label, the default model.
const GOLDEN_FAILED_IMPORT = {
  id: "imp-1",
  source: "langfuse",
  status: "failed" as const,
  label: "Production",
  windowDays: 30,
  itemsRead: 0,
  runsImported: 0,
  truncated: false,
  failure: "auth",
  failureDetail: null,
  startedAt: "2026-11-20T10:00:00.000Z",
  finishedAt: "2026-11-20T10:01:00.000Z",
  relay: false,
};

async function goldenRun(over: Partial<HealthOperationDeps> = {}) {
  const { run } = harness({
    listImports: async () => [GOLDEN_FAILED_IMPORT],
    importSourceLabels: async () => ({ langfuse: "Langfuse" }),
    ...over,
  });
  return JSON.parse(JSON.stringify(await run("get_agent_health", {})));
}

test("get_agent_health of a model with no basis: the output from before RP-1800, plus the import issue (RP-1802)", async () => {
  const golden = JSON.parse(
    readFileSync(new URL("../__fixtures__/agent-health-no-basis.json", import.meta.url), "utf8"),
  );
  for (const out of [await goldenRun()]) {
    const { importIssues, ...rest } = out.data;
    assert.equal(importIssues.length, 1);
    const claim: string = importIssues[0].claim;
    assert.match(claim, /^The Langfuse import of Oct 21 to Nov 20, 2026 failed\./);
    assert.ok(String(out.hint).includes(claim));
    const hint = String(out.hint).replace(` ${claim}`, "").replace(claim, "");
    assert.deepEqual({ ...out, data: rest, hint }, golden);
  }
});

test("with sessionIssueModel on, get_session_issues asks for the model's reads and lists them; off, it asks for none", async () => {
  const read = {
    id: "model_read:ignored_request",
    kind: "model_read" as const,
    subjectKey: "ignored_request",
    statement: "The agent did not do what the user asked, and did not say so.",
    group: "confusion" as const,
    yes: 7,
    asked: 40,
    sessionIds: ["s1", "s2"],
    lastSeenAt: "2026-11-04T00:00:00.000Z",
    archivedAt: null,
  };
  const asked: boolean[] = [];
  const loadSessionIssues: HealthOperationDeps["loadSessionIssues"] = async (request) => {
    asked.push(request.reads === true);
    return { ...(await sessionIssuesPage(request)), ...(request.reads ? { reads: [read] } : {}) };
  };
  const on = harness({ sessionIssueReadsEnabled: async () => true, loadSessionIssues });
  const out = data<{ readByModel?: { id: string; readBy: string; statement: string }[] }>(
    await on.run("get_session_issues", {}),
  );
  assert.deepEqual(out.readByModel, [
    {
      id: "model_read:ignored_request",
      group: "confusion",
      statement: read.statement,
      readBy: "read by a model in 7 of 40 runs",
      runsYes: 7,
      runsAsked: 40,
      countedInCalls: false,
      tier: "hypothesis",
      sessionIds: ["s1", "s2"],
      lastSeenAt: read.lastSeenAt,
    },
  ]);
  const off = harness({ loadSessionIssues });
  const plain = data<{ readByModel?: unknown }>(await off.run("get_session_issues", {}));
  assert.equal(plain.readByModel, undefined);
  assert.deepEqual(asked, [true, false]);
});
