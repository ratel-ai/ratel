import { newProjectHref, projectRoot } from "@/lib/console/navigation";
import { evalsHref } from "@/lib/views/evals/paths";
import { sandboxesHref } from "@/lib/views/sandboxes/paths";
import type { OnboardingStepId } from "./steps";

/**
 * What each onboarding step asks, and of whom: `onboarding_status` gives it to an agent (`personStep` for a person's step). A key never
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
    action: `Run \`${CONNECT_COMMAND}\` in the agent's folder: a person approves it in the browser and the CLI keeps the project's key. Then instrument the agent with the Ratel SDK and run it once. If the install answers 404 (\`ratel connect\` is off there), a person creates a key in Settings › API keys and \`get_sdk_setup\` gives the snippets. Never ask for a key or pass one to a tool.`,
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
    title: "What Ratel does",
    by: "person",
    action:
      "A person looks at what Ratel does (find, fix, guard) on the sample project, in the console. Nothing is asked of them.",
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
    title: "Push to a sandbox",
    by: "agent",
    action:
      "Follow steps 1 to 6 of evals_setup_guide: ratel init, ratel doctor, the secrets a person sets, the project key a person makes, and ratel push, until sandbox_list shows a ready version.",
    tools: ["evals_setup_guide", "sandbox_list"],
  },
  evals: {
    title: "Run the first eval",
    by: "agent",
    action:
      "Follow steps 7 to 10 of evals_setup_guide: a dataset from recent traces, an eval, its first run and a pinned baseline.",
    tools: ["evals_setup_guide", "evals_start_run"],
  },
};

/** The console page where a step is done, also once the setup is over. */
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
      return `${root}/health`;
    case "sample":
      // It has no page of its own in the project: the welcome card shows it.
      return root;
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
 * What the project agent says when it introduces itself, on the naming step: the one line that
 * says what Ratel is. The later steps carry a title and their content, with no line above.
 */
export const AGENT_INTRO = "I read your agent's runs, find what goes wrong and propose the fix.";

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
- \`card\` is the setup card that the person has in front of them on the project's Overview now. When it is about a step you just did, tell them that it is done.
- A step the person does not want: \`onboarding_skip_step\`. \`skipped: false\` brings it back.

Call \`onboarding_status\` again after each step, until \`complete\` is true.

## 3. The first trace

Run \`${CONNECT_COMMAND}\` in the agent's folder. A person approves it in the browser, and the CLI keeps the project's key where the SDK reads it. If the install answers 404, \`ratel connect\` is off there: a person creates a key in Settings › API keys and puts it in the agent's environment, and \`get_sdk_setup\` gives the snippets. Never ask for a key, never put one in a tool call, a file you commit or a message.

## 4. Evals

The sandbox and evals steps follow \`evals_setup_guide\`.
`;
