import {
  agentThreadDetail,
  agentThreads,
  alertDetail,
  alerts,
  fixDetail,
  fixes,
  intentDetail,
  intents,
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
  skillDetail,
  skills,
  taskDetail,
  tasks,
} from "../../harness/data";
import {
  caseDetail,
  datasetDetail,
  datasets,
  evalCases,
  evalDetail,
  evals,
  sandboxRun,
  sandboxVersion,
  trialDetail,
} from "../../harness/evals-data";
import { okResult, type ViewFixtures } from "../../shell/types";

const [first] = intents(8);
const busiest = intents(30, 17)[0];
const quiet = { ...intents(1, 5)[0], tasks: [], tools: [], selfCorrections: 0, askedAgain: 0 };
const [failing] = tasks(8, 23).filter((task) => task.status !== "healthy");
const healthy = { ...tasks(1, 2)[0], status: "healthy" as const, issues: 0, fixes: 0 };
const [fix] = fixes(4);
const [skill] = skills(3);
const [search] = sdkEvents(3);
const [project] = projects(2);
const windowed = {
  window: { since: "2026-10-12T14:00:00.000Z", until: "2026-11-11T14:00:00.000Z" },
};

/** Each bound tool has `<tool>`, `<tool> · dense` and `<tool> · empty` (views/bindings.test.ts checks). */
const fixtures: ViewFixtures = {
  get_intent: { tool: "get_intent", result: okResult(intentDetail(first)) },
  "get_intent · dense": { tool: "get_intent", result: okResult(intentDetail(busiest)) },
  "get_intent · empty": {
    tool: "get_intent",
    result: okResult({ ...intentDetail(quiet), exampleAsks: [] }),
  },
  "get_intent · redacted": { tool: "get_intent", result: okResult(intentDetail(first, true)) },
  get_task: { tool: "get_task", result: okResult(taskDetail(failing)) },
  "get_task · dense": {
    tool: "get_task",
    result: okResult(taskDetail({ ...failing, issues: 6, fixes: 6 }, 8, 29, true)),
  },
  "get_task · empty": { tool: "get_task", result: okResult(taskDetail(healthy, 0)) },
  get_fix: { tool: "get_fix", result: okResult(fixDetail(fix)) },
  "get_fix · dense": {
    tool: "get_fix",
    result: okResult(fixDetail({ ...fix, status: "applied" })),
  },
  "get_fix · empty": {
    tool: "get_fix",
    result: okResult(fixDetail({ ...fix, effect: null }, false)),
  },
  get_skill: { tool: "get_skill", result: okResult(skillDetail(skill)) },
  "get_skill · dense": {
    tool: "get_skill",
    result: okResult(
      skillDetail({
        ...skill,
        model: "claude-sonnet-5-5",
        searchableDescription: "Refunds, chargebacks, duplicate payments",
      }),
    ),
  },
  "get_skill · empty": {
    tool: "get_skill",
    result: okResult(skillDetail({ ...skills(4)[3] }, true)),
  },
  get_prompt: { tool: "get_prompt", result: okResult(promptDetail(prompts(3)[0])) },
  "get_prompt · dense": {
    tool: "get_prompt",
    result: okResult(promptDetail({ ...prompts(3)[0], description: "A long-lived prompt." })),
  },
  "get_prompt · empty": {
    tool: "get_prompt",
    result: okResult(promptDetail(prompts(3)[1], true)),
  },
  get_model: { tool: "get_model", result: okResult(modelDetail(modelConfigs(3)[0])) },
  "get_model · dense": {
    tool: "get_model",
    result: okResult(
      modelDetail({
        ...modelConfigs(3)[0],
        settings: { temperature: 0.7, topP: 0.9, maxOutputTokens: 8192 },
      }),
    ),
  },
  "get_model · empty": {
    tool: "get_model",
    result: okResult(modelDetail(modelConfigs(3)[1])),
  },
  get_sdk_event: { tool: "get_sdk_event", result: okResult(sdkEventDetail(search)) },
  "get_sdk_event · dense": {
    tool: "get_sdk_event",
    result: okResult(sdkEventDetail({ ...search, error: "timeout after 2 s" })),
  },
  "get_sdk_event · empty": {
    tool: "get_sdk_event",
    result: okResult(sdkEventDetail({ ...sdkEvents(3)[2], durationMs: null })),
  },
  "get_sdk_event · redacted": {
    tool: "get_sdk_event",
    result: okResult(sdkEventDetail(search, true)),
  },
  get_project_overview: {
    tool: "get_project_overview",
    result: okResult(projectOverview(project), windowed),
  },
  "get_project_overview · dense": {
    tool: "get_project_overview",
    result: okResult(projectOverview(projects(2)[1]), windowed),
  },
  "get_project_overview · empty": {
    tool: "get_project_overview",
    result: okResult(projectOverview(project, false), windowed),
  },
  get_scorer: { tool: "get_scorer", result: okResult(scorerDetail(scorers(2)[0])) },
  "get_scorer · dense": {
    tool: "get_scorer",
    result: okResult(scorerDetail(scorers(2)[1], 25)),
  },
  "get_scorer · empty": {
    tool: "get_scorer",
    result: okResult(scorerDetail({ ...scorers(1)[0], result: "" }, 0)),
  },
  get_agent_thread: {
    tool: "get_agent_thread",
    result: okResult(agentThreadDetail(agentThreads(1)[0])),
  },
  "get_agent_thread · dense": {
    tool: "get_agent_thread",
    result: okResult(agentThreadDetail(agentThreads(2)[1], 12)),
  },
  "get_agent_thread · empty": {
    tool: "get_agent_thread",
    result: okResult(agentThreadDetail(agentThreads(3)[2], 0)),
  },
  get_alert: { tool: "get_alert", result: okResult(alertDetail(alerts(1)[0])) },
  "get_alert · dense": { tool: "get_alert", result: okResult(alertDetail(alerts(2)[0], 25)) },
  "get_alert · empty": { tool: "get_alert", result: okResult(alertDetail(alerts(3)[2], 0)) },
  evals_get: { tool: "evals_get", result: okResult(evalDetail(evals(3)[0])) },
  "evals_get · dense": {
    tool: "evals_get",
    result: okResult({
      ...evalDetail({ ...evals(3)[1], scorers: ["Answers the ask", "Polite", "Under 5 s"] }, 40),
      runProblem: "The sandbox billing-agent has no ready version.",
    }),
  },
  "evals_get · empty": {
    tool: "evals_get",
    result: okResult({ ...evalDetail({ ...evals(3)[2], scorers: [] }, 0), params: {} }),
  },
  evals_get_dataset: {
    tool: "evals_get_dataset",
    result: okResult(datasetDetail(datasets(3)[0])),
  },
  "evals_get_dataset · dense": {
    tool: "evals_get_dataset",
    result: okResult(datasetDetail(datasets(3)[2], 60)),
  },
  "evals_get_dataset · empty": {
    tool: "evals_get_dataset",
    result: okResult(datasetDetail(datasets(3)[1], 0)),
  },
  evals_get_case: { tool: "evals_get_case", result: okResult(caseDetail(evalCases(3)[0])) },
  "evals_get_case · dense": {
    tool: "evals_get_case",
    result: okResult(caseDetail({ ...evalCases(3)[1], labels: ["smoke", "edge", "regression"] })),
  },
  "evals_get_case · empty": {
    tool: "evals_get_case",
    result: okResult(caseDetail({ ...evalCases(3)[2], labels: [] }, false)),
  },
  "evals_get_case · redacted": {
    tool: "evals_get_case",
    result: okResult({
      ...caseDetail(evalCases(3)[0]),
      version: {
        ...caseDetail(evalCases(3)[0]).version,
        input: null,
        expectedOutput: null,
        sourceOutput: null,
        earlierTurns: 0,
      },
      contentWithheld: true,
    }),
  },
  evals_get_trial: { tool: "evals_get_trial", result: okResult(trialDetail()) },
  "evals_get_trial · dense": { tool: "evals_get_trial", result: okResult(trialDetail(64, 5)) },
  "evals_get_trial · empty": {
    tool: "evals_get_trial",
    result: okResult({ ...trialDetail(65, 0), output: null, costUsd: null }),
  },
  sandbox_get_version: {
    tool: "sandbox_get_version",
    result: okResult(sandboxVersion("support-agent", "0b6f2a1c-5d3e-4f10-a2b4-7c8d9e0f1a2b")),
  },
  "sandbox_get_version · dense": {
    tool: "sandbox_get_version",
    result: okResult(
      sandboxVersion(
        "billing-agent",
        "1c7a3b2d-6e4f-4a21-b3c5-8d9e0f1a2b3c",
        true,
        "The image did not answer the smoke check in 60 s.",
      ),
    ),
  },
  "sandbox_get_version · empty": {
    tool: "sandbox_get_version",
    result: okResult(sandboxVersion("triage-agent", "2d8b4c3e-7f5a-4b32-c4d6-9e0f1a2b3c4d", false)),
  },
  sandbox_get_run: { tool: "sandbox_get_run", result: okResult(sandboxRun()) },
  "sandbox_get_run · dense": {
    tool: "sandbox_get_run",
    result: okResult(sandboxRun(72, 12, true)),
  },
  "sandbox_get_run · empty": {
    tool: "sandbox_get_run",
    result: okResult({ ...sandboxRun(73, 0), params: {}, logs: { text: "", truncated: false } }),
  },
  onboarding_status: {
    tool: "onboarding_status",
    result: okResult(onboarding(["done", "todo", "skipped", "todo", "done", "running"])),
  },
  "onboarding_status · dense": {
    tool: "onboarding_status",
    result: okResult(
      onboarding([
        "done",
        "todo",
        "done",
        "done",
        "running",
        "done",
        "todo",
        "todo",
        "todo",
        "todo",
      ]),
    ),
  },
  "onboarding_status · empty": {
    tool: "onboarding_status",
    result: okResult(onboarding(["done"])),
  },
};

/** onboarding_status's data (lib/mcp/operations/onboarding.ts) with these step states, in order. */
function onboarding(states: readonly string[]) {
  const steps = [
    ["name", "Name the project"],
    ["github", "Link the GitHub repository"],
    ["slack", "Connect Slack"],
    ["traces", "Send the first trace"],
    ["backfill", "Import past runs"],
    ["scorer", "Add a scorer"],
    ["alert", "Add an alert"],
    ["dashboards", "Add a dashboard"],
    ["sandbox", "Push the agent to a sandbox"],
    ["evals", "Run the first eval"],
  ] as const;
  // Six states: the open-source edition with githubRepositories and evals on (no backfill).
  const shown = states.length === 6 ? [0, 1, 2, 3, 5, 8].map((i) => steps[i]) : steps;
  const rows = states.map((state, i) => {
    const [id, title] = shown[i] ?? steps[0];
    if (state !== "todo") return { id, title, state };
    return id === "github" || id === "slack"
      ? {
          id,
          title,
          state,
          personStep: "A person installs the app and links it in Settings.",
          consoleUrl: "https://console.example/project/settings",
        }
      : {
          id,
          title,
          state,
          action: "Do it with the tools this step names.",
          tools: ["change_scorer"],
        };
  });
  const passed = rows.filter((row) => row.state === "done" || row.state === "skipped").length;
  return {
    summary: `Support Copilot: ${passed} of ${rows.length} steps done or skipped.`,
    project: { id: "6f1c2a40-8b7e-4c1d-9a51-3e2b7d0c9f11", name: "Support Copilot" },
    next: rows.find((row) => row.state === "todo")?.id ?? null,
    complete: passed === rows.length,
    steps: rows,
  };
}

export default fixtures;
