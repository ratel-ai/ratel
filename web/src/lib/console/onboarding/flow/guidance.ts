import { newProjectHref, projectRoot } from "@/lib/console/navigation";
import { evalsHref } from "@/lib/views/evals/paths";
import { sandboxesHref } from "@/lib/views/sandboxes/paths";
import type { OnboardingStepId } from "./steps";
import { flowStepHref } from "./walk";

/**
 * What each onboarding step asks, and of whom: the console's /onboarding shows it to a person,
 * and `onboarding_status` gives it to an agent (`personStep` for a person's step). A key never
 * passes through MCP: an agent gets the project's key with `ratel connect`.
 */

/** Connects the agent's folder to the project: a person approves it, the CLI keeps the key. */
export const CONNECT_COMMAND = "npx @ratel-ai/cli connect";

export type StepGuidance = {
  title: string;
  /** Who does it: a person (a browser consent, a choice only they make) or the coding agent. */
  by: "person" | "agent";
  /** One sentence: what to do. For a person's step, the sentence an agent relays. */
  action: string;
  /** The MCP tools an agent uses for it, in order. */
  tools?: readonly string[];
  /** The shell command an agent runs for it. */
  command?: string;
};

/**
 * Background work the flow's pill names while it runs: only work a later step waits on. GitHub's
 * agent detection is not named: the GitHub step shows what it finds, and nothing waits on it.
 */
export const RUNNING_LABEL: Readonly<Partial<Record<OnboardingStepId, string>>> = {
  backfill: "Importing past runs",
  sandbox: "Building the sandbox",
  evals: "Running the first eval",
};

export const STEP_GUIDANCE: Readonly<Record<OnboardingStepId, StepGuidance>> = {
  name: {
    title: "Name the project",
    by: "agent",
    action: "Create the project with create_project, named after the agent it observes.",
    tools: ["create_project"],
  },
  traces: {
    title: "Connect your agent",
    by: "agent",
    action: `Run \`${CONNECT_COMMAND}\` in the agent's folder: a person approves it in the browser and the CLI keeps the project's key. Then instrument the agent with the Ratel SDK and run it once. Never ask for a key or pass one to a tool.`,
    command: CONNECT_COMMAND,
    tools: ["get_traces_ingest_diagnostics"],
  },
  backfill: {
    title: "Import past runs",
    by: "person",
    action:
      "A person starts the import of the agent's past runs in the console. It is the fastest way to a first finding: the reading starts on the imported runs.",
  },
  sample: {
    title: "See what Ratel finds",
    by: "person",
    action:
      "A person looks at a finding, its fix and its guard on the sample project, in the console, while the first runs of their own agent are on their way.",
  },
  scorer: {
    title: "Add a scorer",
    by: "agent",
    action:
      "Add a scorer that grades what matters for this agent: try it with test_scorer, then create it with change_scorer.",
    tools: ["list_scorers", "test_scorer", "change_scorer"],
  },
  alert: {
    title: "Add an alert",
    by: "agent",
    action: "Create an alert on a figure that should wake someone up, with change_alert.",
    tools: ["list_alerts", "change_alert"],
  },
  slack: {
    title: "Connect Slack",
    by: "person",
    action:
      "A person installs the Ratel Slack app for the organization in its Settings › Slack, so alerts and the agents can post there.",
  },
  dashboards: {
    title: "Add a dashboard",
    by: "agent",
    action:
      "Start from a template (list_dashboard_templates, import_dashboard) or build one with change_dashboard.",
    tools: ["list_dashboard_templates", "import_dashboard", "change_dashboard"],
  },
  github: {
    title: "Link the GitHub repository",
    by: "person",
    action:
      "A person installs the Ratel GitHub App on the agent's repository and links it in the project's Settings › Repositories. Ratel then detects the code agents in it.",
    tools: ["repository_list", "code_agent_list"],
  },
  sandbox: {
    title: "Push the agent to a sandbox",
    by: "agent",
    action:
      "Follow steps 1 to 5 of evals_setup_guide: ratel init, ratel doctor, the secrets a person sets, and ratel push, until sandbox_list shows a ready version.",
    tools: ["evals_setup_guide", "sandbox_list"],
  },
  evals: {
    title: "Run the first eval",
    by: "agent",
    action:
      "Follow steps 6 to 9 of evals_setup_guide: a dataset from recent traces, an eval, its first run and a pinned baseline.",
    tools: ["evals_setup_guide", "evals_start_run"],
  },
};

/** The console page where a step is done. */
export function stepHref(
  step: OnboardingStepId,
  ids: { projectId: string; organizationSlug: string },
): string {
  const root = projectRoot(ids.projectId);
  switch (step) {
    case "name":
      return newProjectHref(ids.organizationSlug);
    case "github":
      return `${root}/settings/repositories`;
    case "slack":
      return `/org/${encodeURIComponent(ids.organizationSlug)}/settings/slack`;
    case "traces":
      return `${root}/traces`;
    case "backfill":
      return root;
    case "sample":
      // The sample has no page of its own in the project: it is a step of the flow.
      return flowStepHref(ids.projectId, "sample");
    case "scorer":
      return `${root}/scorers`;
    case "alert":
      return `${root}/alerts`;
    case "dashboards":
      return `${root}/dashboards`;
    case "sandbox":
      return sandboxesHref(ids.projectId);
    case "evals":
      return evalsHref(ids.projectId);
  }
}

/**
 * What the project agent says over each step of the console's flow, in one short line: why the
 * step comes now and what it gets the person. The naming step's line is its introduction.
 */
export const AGENT_HINT: Readonly<Record<OnboardingStepId, string>> = {
  name: "I watch your agent's runs, find what goes wrong and propose fixes. Name the project after the agent I watch.",
  traces:
    "Everything I find comes from your agent's runs, so they come first. Start this, then go on: I tell you when the first one is in.",
  backfill:
    "Import past runs, and I read them at once: it is the fastest way to a first finding on your own agent.",
  sample:
    "While your runs are on their way, here is what I do with them, on a sample agent with a month of runs.",
  scorer: "Tell me what a good run does. I grade each run against it.",
  alert: "Tell me when to call you. I watch the numbers and post when one crosses the line.",
  slack: "An alert needs a place to post. Connect Slack, and I post there, with my findings.",
  dashboards: "Say which figures you check often. I keep them on one page.",
  github:
    "When I find a fix, I name the file and the line to change. For that I need to read the agent's repository.",
  sandbox: "A sandbox lets me run your agent safely, to test a change before you ship it.",
  evals: "Run the first eval. Then I compare each change against it.",
};

/** `onboarding_setup_guide`: how an agent walks the flow. A test checks every tool it names. */
export const ONBOARDING_SETUP_GUIDE = `# Set up Ratel for an agent

Ratel observes an agent, scores it and tests changes to it. Set it up step by step: \`onboarding_status\` says which steps there are for this project, the state of each (done, running, todo or skipped) and the next one.

## 1. The project

Call \`list_projects\`. With no project for this agent yet, create one with \`create_project\` (a name of 2 to 60 characters). It returns the project, never a key.

## 2. The loop

Call \`onboarding_status\` with the project. Do the step it names as \`next\`:

- A step with \`personStep\` is a person's: relay the sentence and its \`consoleUrl\`, then go on with the next step you can do.
- A step with \`command\` or \`tools\` is yours.
- A \`running\` step waits on background work (an import, a detection, a build, a run): go on, and look again later.
- The \`sample\` step is a person's look at the sample project. It never blocks you: go on with the next step.
- A step the person does not want: \`onboarding_skip_step\`. \`skipped: false\` brings it back.

Call \`onboarding_status\` again after each step, until \`complete\` is true.

## 3. The first trace

Run \`${CONNECT_COMMAND}\` in the agent's folder. A person approves it in the browser, and the CLI keeps the project's key where the SDK reads it. Never ask for a key, never put one in a tool call, a file you commit or a message.

## 4. Evals

The sandbox and evals steps follow \`evals_setup_guide\`.
`;
