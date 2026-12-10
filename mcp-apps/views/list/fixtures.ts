import {
  agentMemory,
  agentRoutineRuns,
  agentRoutines,
  agentThreadDetail,
  agentThreads,
  alertDestinations,
  alertDetail,
  alerts,
  attributeMapping,
  dashboards,
  declaredTools,
  declaredToolsResult,
  fixDetail,
  fixes,
  fixesResult,
  insightRowsView,
  insights,
  intentDetail,
  intents,
  invokedTools,
  locationAttributes,
  logs,
  modelConfigs,
  modelDetail,
  projectOverview,
  projects,
  promptDetail,
  prompts,
  scorerDetail,
  scorers,
  sdkEventDetail,
  sdkEvents,
  sdkEventsResult,
  shipments,
  skillDetail,
  skills,
  slackChannels,
  spanGroups,
  taskDetail,
  tasks,
  tasksResult,
  traceDetail,
  traceProperties,
  traces,
} from "../../harness/data";
import {
  caseDetail,
  datasetDetail,
  datasets,
  evalCases,
  evalDetail,
  evalRuns,
  evals,
  libraryScorers,
  sandboxes,
  sandboxVersion,
} from "../../harness/evals-data";
import { okResult, type ViewFixture, type ViewFixtures } from "../../shell/types";

/**
 * Each bound tool has `<tool>` (a page, its first row's detail and, where the
 * tool pages, the next page), `<tool> · dense` and `<tool> · empty`
 * (views/bindings.test.ts checks). Shapes follow lib/mcp/operations.
 */
const projectId = "6f1c2a40-8b7e-4c1d-9a51-3e2b7d0c9f11";
const input = { projectId };
const cut = { truncated: true };
const windowed = {
  window: { since: "2026-10-12T14:00:00.000Z", until: "2026-11-11T14:00:00.000Z" },
};

function scenarios(
  tool: string,
  normal: ViewFixture,
  dense: ViewFixture,
  empty: ViewFixture,
): ViewFixtures {
  return { [tool]: normal, [`${tool} · dense`]: dense, [`${tool} · empty`]: empty };
}

const someTraces = traces(12);
const someIntents = intents(8);
const someTasks = tasks(8);
/** The row the list shows first (busiest), so the Panel's title and body agree. */
const busiestTask = [...someTasks].sort((a, b) => b.runs - a.runs)[0];
const denseTasks = tasks(25, 5);
const someFixes = fixes(9);
const someSkills = skills(10);
const someEvents = sdkEvents(14);
const someProjects = projects(4);
const someEvals = evals(7);
/** The row the list shows first (A to Z), so the Panel's title and body agree. */
const firstEval = [...someEvals].sort((a, b) => a.name.localeCompare(b.name))[0];
const someDatasets = datasets(6);
const someCases = evalCases(9);
const someSandboxes = sandboxes(3);

const fixtures: ViewFixtures = {
  ...scenarios(
    "list_traces",
    {
      tool: "list_traces",
      input: { since: "2026-11-10T14:00:00Z" },
      result: okResult(
        { count: someTraces.length, hasMore: true, nextCursor: "c2", traces: someTraces },
        cut,
      ),
      calls: {
        get_trace: okResult(traceDetail(someTraces[0].traceId)),
        list_traces: okResult({
          count: 6,
          hasMore: false,
          nextCursor: null,
          traces: traces(6, 99),
        }),
      },
    },
    {
      tool: "list_traces",
      result: okResult({ count: 50, hasMore: false, nextCursor: null, traces: traces(50, 21) }),
      calls: { get_trace: okResult(traceDetail("dense")) },
    },
    {
      tool: "list_traces",
      result: okResult({ count: 0, hasMore: false, nextCursor: null, traces: [] }),
    },
  ),
  ...scenarios(
    "list_intents",
    {
      tool: "list_intents",
      input,
      result: okResult({
        status: "ready",
        computedAt: "2026-11-11T09:00:00Z",
        windowDays: 30,
        capped: false,
        intents: someIntents,
      }),
      calls: { get_intent: okResult(intentDetail(someIntents[0])) },
    },
    {
      tool: "list_intents",
      input,
      result: okResult({
        status: "ready",
        computedAt: "2026-11-11T09:00:00Z",
        windowDays: 30,
        capped: true,
        intents: intents(30, 17),
      }),
    },
    {
      tool: "list_intents",
      input,
      result: okResult({
        status: "ready",
        computedAt: "2026-11-11T09:00:00Z",
        windowDays: 30,
        capped: false,
        intents: [],
      }),
    },
  ),
  "list_intents · redacted": {
    tool: "list_intents",
    input,
    result: okResult({
      status: "ready",
      computedAt: "2026-11-11T09:00:00Z",
      windowDays: 30,
      capped: false,
      intents: someIntents,
    }),
    calls: { get_intent: okResult(intentDetail(someIntents[0], true)) },
  },
  ...scenarios(
    "list_tasks",
    {
      tool: "list_tasks",
      input,
      result: okResult(tasksResult(someTasks)),
      calls: { get_task: okResult(taskDetail(busiestTask)) },
    },
    {
      tool: "list_tasks",
      input,
      result: okResult(tasksResult(denseTasks), cut),
      calls: {
        get_task: okResult(taskDetail([...denseTasks].sort((a, b) => b.runs - a.runs)[0], 8)),
      },
    },
    { tool: "list_tasks", input, result: okResult(tasksResult([])) },
  ),
  ...scenarios(
    "list_fixes",
    {
      tool: "list_fixes",
      input,
      result: okResult(fixesResult(someFixes)),
      calls: { get_fix: okResult(fixDetail(someFixes[0])) },
    },
    {
      tool: "list_fixes",
      input,
      result: okResult(fixesResult(fixes(40, 3)), cut),
      calls: { get_fix: okResult(fixDetail(fixes(40, 3)[0])) },
    },
    { tool: "list_fixes", input, result: okResult(fixesResult([])) },
  ),
  ...scenarios(
    "list_insights",
    // The view model carries Agent health's rows: one per kind of issue, though the tool returns every issue.
    {
      tool: "list_insights",
      input,
      result: okResult({ count: 7, insights: insights(7) }, { view: insightRowsView(insights(7)) }),
    },
    {
      tool: "list_insights",
      input,
      result: okResult(
        { count: 30, insights: insights(30, 9) },
        { ...cut, view: insightRowsView(insights(30, 9)) },
      ),
    },
    {
      tool: "list_insights",
      input,
      result: okResult({ count: 0, insights: [] }, { view: insightRowsView([]) }),
    },
  ),
  // A host that passes no view model: the list is the tool's own rows, one per issue.
  "list_insights · no view model": {
    tool: "list_insights",
    input,
    result: okResult({ count: 7, insights: insights(7) }),
  },
  // The call asked for the slowest runs: the rows stay in the tool's order and Duration reads as sorted.
  "list_traces · sorted by duration": {
    tool: "list_traces",
    input: { since: "2026-11-10T14:00:00Z", sort: "duration" },
    result: okResult({
      count: someTraces.length,
      hasMore: false,
      nextCursor: null,
      traces: [...someTraces].sort((a, b) => b.durationMs - a.durationMs),
    }),
    calls: { get_trace: okResult(traceDetail(someTraces[0].traceId)) },
  },
  ...scenarios(
    "list_skills",
    {
      tool: "list_skills",
      input,
      result: okResult({ count: someSkills.length, offset: 0, skills: someSkills }),
      calls: { get_skill: okResult(skillDetail(someSkills[0])) },
    },
    {
      tool: "list_skills",
      input,
      result: okResult({ count: 50, offset: 0, skills: skills(50, 2) }, cut),
      calls: { get_skill: okResult(skillDetail(skills(50, 2)[0])) },
    },
    { tool: "list_skills", input, result: okResult({ count: 0, offset: 0, skills: [] }) },
  ),
  ...scenarios(
    "list_prompts",
    {
      tool: "list_prompts",
      input,
      result: okResult({ count: 6, prompts: prompts(6) }),
      calls: { get_prompt: okResult(promptDetail(prompts(6)[0])) },
    },
    {
      tool: "list_prompts",
      input,
      result: okResult({ count: 40, prompts: prompts(40, 3) }),
      calls: { get_prompt: okResult(promptDetail(prompts(40, 3)[0])) },
    },
    { tool: "list_prompts", input, result: okResult({ count: 0, prompts: [] }) },
  ),
  ...scenarios(
    "list_models",
    {
      tool: "list_models",
      input,
      result: okResult({ count: 4, models: modelConfigs(4) }),
      calls: { get_model: okResult(modelDetail(modelConfigs(4)[0])) },
    },
    {
      tool: "list_models",
      input,
      result: okResult({ count: 24, models: modelConfigs(24, 7) }),
      calls: { get_model: okResult(modelDetail(modelConfigs(24, 7)[0])) },
    },
    { tool: "list_models", input, result: okResult({ count: 0, models: [] }) },
  ),
  ...scenarios(
    "list_shipments",
    { tool: "list_shipments", input, result: okResult({ count: 6, shipments: shipments(6) }) },
    {
      tool: "list_shipments",
      input,
      result: okResult({ count: 40, shipments: shipments(25, 8) }, cut),
    },
    { tool: "list_shipments", input, result: okResult({ count: 0, shipments: [] }) },
  ),
  ...scenarios(
    "list_sdk_events",
    {
      tool: "list_sdk_events",
      input,
      result: okResult(sdkEventsResult(someEvents), windowed),
      calls: { get_sdk_event: okResult(sdkEventDetail(someEvents[0])) },
    },
    {
      tool: "list_sdk_events",
      input,
      result: okResult(sdkEventsResult(sdkEvents(60, 4)), { ...windowed, ...cut }),
      calls: { get_sdk_event: okResult(sdkEventDetail(sdkEvents(60, 4)[0])) },
    },
    { tool: "list_sdk_events", input, result: okResult(sdkEventsResult([]), windowed) },
  ),
  "list_sdk_events · redacted": {
    tool: "list_sdk_events",
    input,
    result: okResult(sdkEventsResult(sdkEvents(14, 47, true), true), windowed),
    calls: { get_sdk_event: okResult(sdkEventDetail(sdkEvents(14, 47, true)[0], true)) },
  },
  ...scenarios(
    "list_logs",
    {
      tool: "list_logs",
      input,
      result: okResult({ count: 20, hasMore: true, nextCursor: "l2", logs: logs(20) }, windowed),
      calls: {
        list_logs: okResult(
          { count: 8, hasMore: false, nextCursor: null, logs: logs(8, 77) },
          windowed,
        ),
      },
    },
    {
      tool: "list_logs",
      input,
      result: okResult(
        { count: 50, hasMore: false, nextCursor: null, logs: logs(50, 3) },
        windowed,
      ),
    },
    {
      tool: "list_logs",
      input,
      result: okResult({ count: 0, hasMore: false, nextCursor: null, logs: [] }, windowed),
    },
  ),
  ...scenarios(
    "list_projects",
    {
      tool: "list_projects",
      result: okResult({ count: someProjects.length, projects: someProjects }),
      calls: { get_project_overview: okResult(projectOverview(someProjects[0]), windowed) },
    },
    {
      tool: "list_projects",
      result: okResult({ count: 24, projects: projects(24, 6) }),
      calls: {
        get_project_overview: okResult(projectOverview(projects(24, 6)[0], false), windowed),
      },
    },
    { tool: "list_projects", result: okResult({ count: 0, projects: [] }) },
  ),
  ...scenarios(
    "list_span_groups",
    {
      tool: "list_span_groups",
      input: { ...input, groupBy: "name" },
      result: okResult(
        { source: "otel_spans", groupBy: "name", count: 8, total: 8, operations: spanGroups(8) },
        windowed,
      ),
    },
    {
      tool: "list_span_groups",
      input: { ...input, groupBy: "name" },
      result: okResult(
        {
          source: "otel_spans",
          groupBy: "name",
          count: 50,
          total: 64,
          operations: spanGroups(50, 2),
        },
        { ...windowed, ...cut },
      ),
    },
    {
      tool: "list_span_groups",
      input,
      result: okResult(
        { source: "otel_spans", groupBy: "name", count: 0, total: 0, operations: [] },
        windowed,
      ),
    },
  ),
  ...scenarios(
    "list_invoked_tools",
    {
      tool: "list_invoked_tools",
      input,
      result: okResult({ count: 8, total: 8, tools: invokedTools(8) }),
    },
    {
      tool: "list_invoked_tools",
      input,
      result: okResult({ count: 40, total: 52, tools: invokedTools(40, 3) }, cut),
    },
    { tool: "list_invoked_tools", input, result: okResult({ count: 0, total: 0, tools: [] }) },
  ),
  ...scenarios(
    "list_declared_tools",
    {
      tool: "list_declared_tools",
      input,
      result: okResult(declaredToolsResult(declaredTools(10))),
    },
    {
      tool: "list_declared_tools",
      input,
      result: okResult(declaredToolsResult(declaredTools(40, 5)), cut),
    },
    { tool: "list_declared_tools", input, result: okResult(declaredToolsResult([])) },
  ),
  ...scenarios(
    "list_scorers",
    {
      tool: "list_scorers",
      input,
      result: okResult({ count: 6, scorers: scorers(6), href: "/project/p1/scorers" }),
      calls: { get_scorer: okResult(scorerDetail(scorers(6)[0])) },
    },
    {
      tool: "list_scorers",
      input,
      result: okResult({ count: 40, scorers: scorers(25), href: "/project/p1/scorers" }, cut),
    },
    {
      tool: "list_scorers",
      input,
      result: okResult({ count: 0, scorers: [], href: "/project/p1/scorers" }),
    },
  ),
  ...scenarios(
    "list_alerts",
    {
      tool: "list_alerts",
      input,
      result: okResult({ count: 5, alerting: 1, alerts: alerts(5), href: "/project/p1/alerts" }),
      calls: { get_alert: okResult(alertDetail(alerts(1)[0])) },
    },
    {
      tool: "list_alerts",
      input,
      result: okResult({ count: 40, alerting: 5, alerts: alerts(25) }, cut),
    },
    { tool: "list_alerts", input, result: okResult({ count: 0, alerting: 0, alerts: [] }) },
  ),
  ...scenarios(
    "list_alert_destinations",
    {
      tool: "list_alert_destinations",
      input,
      result: okResult({ count: 3, destinations: alertDestinations(3) }),
    },
    {
      tool: "list_alert_destinations",
      input,
      result: okResult({ count: 20, destinations: alertDestinations(20) }),
    },
    { tool: "list_alert_destinations", input, result: okResult({ count: 0, destinations: [] }) },
  ),
  ...scenarios(
    "list_slack_channels",
    {
      tool: "list_slack_channels",
      input,
      result: okResult({ count: 4, channels: slackChannels(4) }),
    },
    {
      tool: "list_slack_channels",
      input,
      result: okResult({ count: 40, channels: slackChannels(25) }, cut),
    },
    { tool: "list_slack_channels", input, result: okResult({ count: 0, channels: [] }) },
  ),
  ...scenarios(
    "get_location_attributes",
    { tool: "get_location_attributes", input, result: okResult(locationAttributes()) },
    {
      tool: "get_location_attributes",
      input,
      result: okResult(locationAttributes("app.request.", 4)),
    },
    { tool: "get_location_attributes", input, result: okResult({ attributes: {}, rows: [] }) },
  ),
  ...scenarios(
    "get_attribute_mapping",
    {
      tool: "get_attribute_mapping",
      input,
      result: okResult(attributeMapping(["order_ref", "mastra.metadata.threadId"], true)),
    },
    {
      tool: "get_attribute_mapping",
      input,
      // More keys than a mapping can have: the layout of a full table.
      result: okResult(
        attributeMapping(
          Array.from({ length: 20 }, (_, index) => `app.checkout.session_ref_${index}`),
        ),
      ),
    },
    { tool: "get_attribute_mapping", input, result: okResult(attributeMapping([])) },
  ),
  ...scenarios(
    "list_trace_properties",
    { tool: "list_trace_properties", input, result: okResult(traceProperties(8)) },
    { tool: "list_trace_properties", input, result: okResult(traceProperties(40, 12)) },
    {
      tool: "list_trace_properties",
      input,
      result: okResult({ summary: "No trace property yet", count: 0, rows: [], href: "/p" }),
    },
  ),
  ...scenarios(
    "list_agent_threads",
    {
      tool: "list_agent_threads",
      input,
      result: okResult({ count: 4, threads: agentThreads(4), href: "/project/p1/agent" }),
      calls: { get_agent_thread: okResult(agentThreadDetail(agentThreads(1)[0])) },
    },
    {
      tool: "list_agent_threads",
      input,
      result: okResult({ count: 30, threads: agentThreads(30), href: "/project/p1/agent" }),
    },
    { tool: "list_agent_threads", input, result: okResult({ count: 0, threads: [] }) },
  ),
  ...scenarios(
    "list_agent_routines",
    {
      tool: "list_agent_routines",
      input,
      result: okResult({
        summary:
          "4 routines: Trace sweep (periodic 0 */6 * * *, on); Scorer watch (triggered, on); Event triage (triggered, on); Error rate check (periodic 0 */6 * * *, paused).",
        count: 4,
        routines: agentRoutines(4),
        href: "/project/p1/agent/routines",
      }),
      calls: {
        list_agent_routine_runs: okResult({
          summary:
            "Trace sweep: 3 runs. The last one succeeded (schedule), cost $0.05, made 1 card.",
          routine: agentRoutines(1)[0],
          count: 3,
          runs: agentRoutineRuns(3),
        }),
      },
    },
    {
      tool: "list_agent_routines",
      input,
      result: okResult({
        summary: "24 routines.",
        count: 24,
        routines: agentRoutines(24),
        href: "/project/p1/agent/routines",
      }),
    },
    {
      tool: "list_agent_routines",
      input,
      result: okResult({ summary: "No routine yet.", count: 0, routines: [] }),
    },
  ),
  ...scenarios(
    "list_agent_memory",
    {
      tool: "list_agent_memory",
      input,
      result: okResult({
        summary: "5 memory items: 4 of the project, 1 of your own.",
        count: 5,
        items: agentMemory(5),
        href: "/project/p1/agent/memory",
      }),
    },
    {
      tool: "list_agent_memory",
      input,
      result: okResult({
        summary: "40 memory items: 32 of the project, 8 of your own.",
        count: 40,
        items: agentMemory(40),
        href: "/project/p1/agent/memory",
      }),
    },
    {
      tool: "list_agent_memory",
      input,
      result: okResult({ summary: "The agent remembers nothing yet.", count: 0, items: [] }),
    },
  ),
  ...scenarios(
    "list_agent_routine_runs",
    {
      tool: "list_agent_routine_runs",
      input: { ...input, routineId: agentRoutines(1)[0]?.id },
      result: okResult({
        summary: "Trace sweep: 5 runs. The last one succeeded (schedule), cost $0.05, made 1 card.",
        routine: agentRoutines(1)[0],
        count: 5,
        runs: agentRoutineRuns(5),
      }),
    },
    {
      tool: "list_agent_routine_runs",
      input: { ...input, routineId: agentRoutines(1)[0]?.id },
      result: okResult({
        summary: "Trace sweep: 50 runs.",
        routine: agentRoutines(1)[0],
        count: 50,
        runs: agentRoutineRuns(50),
      }),
    },
    {
      tool: "list_agent_routine_runs",
      input: { ...input, routineId: agentRoutines(1)[0]?.id },
      result: okResult({
        summary: "Trace sweep: no run yet.",
        routine: agentRoutines(1)[0],
        count: 0,
        runs: [],
      }),
    },
  ),
  ...scenarios(
    "list_dashboards",
    {
      tool: "list_dashboards",
      input,
      result: okResult({ count: 4, dashboards: dashboards(4), href: "/project/p1/dashboards" }),
    },
    {
      tool: "list_dashboards",
      input,
      result: okResult({ count: 40, dashboards: dashboards(25) }, cut),
    },
    { tool: "list_dashboards", input, result: okResult({ count: 0, dashboards: [] }) },
  ),
  ...scenarios(
    "evals_list",
    {
      tool: "evals_list",
      input,
      result: okResult({ evals: someEvals }),
      calls: { evals_get: okResult(evalDetail(firstEval)) },
    },
    { tool: "evals_list", input, result: okResult({ evals: evals(30, 5) }) },
    { tool: "evals_list", input, result: okResult({ evals: [] }) },
  ),
  ...scenarios(
    "evals_list_datasets",
    {
      tool: "evals_list_datasets",
      input,
      result: okResult({ datasets: someDatasets }),
      calls: { evals_get_dataset: okResult(datasetDetail(someDatasets[0])) },
    },
    { tool: "evals_list_datasets", input, result: okResult({ datasets: datasets(24, 7) }) },
    { tool: "evals_list_datasets", input, result: okResult({ datasets: [] }) },
  ),
  ...scenarios(
    "evals_list_runs",
    {
      tool: "evals_list_runs",
      input,
      result: okResult({ runs: evalRuns(8), baselineRunId: evalRuns(8)[3]?.runId ?? null }),
    },
    {
      tool: "evals_list_runs",
      input,
      result: okResult({ runs: evalRuns(50, 9), baselineRunId: evalRuns(50, 9)[3]?.runId }),
    },
    { tool: "evals_list_runs", input, result: okResult({ runs: [], baselineRunId: null }) },
  ),
  ...scenarios(
    "evals_list_cases",
    {
      tool: "evals_list_cases",
      input,
      result: okResult({ cases: someCases }),
      calls: { evals_get_case: okResult(caseDetail(someCases[0])) },
    },
    { tool: "evals_list_cases", input, result: okResult({ cases: evalCases(100, 3) }, cut) },
    { tool: "evals_list_cases", input, result: okResult({ cases: [] }) },
  ),
  ...scenarios(
    "evals_list_scorers",
    { tool: "evals_list_scorers", input, result: okResult({ scorers: libraryScorers(9) }) },
    { tool: "evals_list_scorers", input, result: okResult({ scorers: libraryScorers(30, 4) }) },
    { tool: "evals_list_scorers", input, result: okResult({ scorers: [] }) },
  ),
  ...scenarios(
    "sandbox_list",
    {
      tool: "sandbox_list",
      input,
      result: okResult({ sandboxes: someSandboxes }),
      calls: {
        sandbox_get_version: okResult(
          sandboxVersion(someSandboxes[0].name, someSandboxes[0].versionId ?? ""),
        ),
      },
    },
    { tool: "sandbox_list", input, result: okResult({ sandboxes: sandboxes(22, 8) }, cut) },
    { tool: "sandbox_list", input, result: okResult({ sandboxes: [] }) },
  ),
};

export default fixtures;
