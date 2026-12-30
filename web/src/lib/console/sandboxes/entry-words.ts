/**
 * The words of the way into the Sandboxes wizard (decision no-builder-wording). A simulated
 * sandbox needs the edition's builder (`sandboxBuilderAvailable`, a Ratel Cloud feature): without
 * it no page offers a simulated agent. Pure, for the tests.
 */

export type SandboxEntryWords = {
  /** The button of Settings > Repositories before the first agent. */
  firstAgent: string;
};

/**
 * The way into a new sandbox. With GitHub, `New sandbox` opens the list of what Ratel found, and
 * `Push your image` is a second action there. GitHub is not required.
 */
export const NEW_SANDBOX_WORDS = {
  button: "New sandbox",
  pushImage: "Push your image",
  emptyState: "New sandbox shows the agents and the MCP servers that Ratel found in your code.",
} as const;

/** The first step of the wizard: the list of the MCP servers, then the agents. */
export const TARGET_STEP_WORDS = {
  title: "What do you want to test?",
  line: "The MCP servers and the agents that Ratel found in your repositories.",
  addRepository: "Add a repository",
  existingSandbox: "Use a sandbox you have",
  states: { ready: "Ready", needs_setup: "Needs setup", cannot_run: "Cannot run" },
} as const;

/** "17 agents and 1 MCP server", or that Ratel found nothing. */
export function foundLine({ agents, servers }: { agents: number; servers: number }): string {
  const parts = [
    agents > 0 ? plural(agents, "agent") : null,
    servers > 0 ? plural(servers, "MCP server") : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(" and ") : "No agent or MCP server found";
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

const WITH_BUILDER: SandboxEntryWords = {
  firstAgent: "Build your first simulated agent",
};

const WITHOUT_BUILDER: SandboxEntryWords = {
  firstAgent: "Add your first agent",
};

/**
 * The words of the wizard's Sandbox step. The CI block belongs to `Your image` only: the key and the
 * workflow set up the customer's GitHub Actions, which build the image and push it to this Ratel.
 * Neither has a relation to a simulated sandbox or to Ratel Cloud.
 */
export const SANDBOX_STEP_WORDS = {
  ciHeading: "Set up your CI",
  ciLine: "Your GitHub Actions build the image and push it to Ratel.",
  addKey: "Add RATEL_API_KEY to GitHub Actions",
  keySet: "RATEL_API_KEY is set",
  rotateKey: "Rotate",
  openWorkflow: "Open a pull request with the workflow",
  updateWorkflow: "Update the pull request",
} as const;

/**
 * An agent with no `ratel.yaml`: the build of its Dockerfile ends at the smoke check, because the
 * image does not answer a run. The step says so before the build.
 */
export const UNPREPARED_AGENT_WORDS = {
  title: "Ratel cannot start this agent yet",
  why: (dockerfile: string | null) =>
    dockerfile
      ? `The code has no ratel.yaml for this agent. ${dockerfile} probably starts your app and not the agent, so its build fails when Ratel checks it.`
      : "The code has no ratel.yaml for this agent, and no Dockerfile.",
  next: "Give this prompt to your coding agent. It adds the files that start the agent. Push them, then come back here.",
  prompt: "Prompt for your coding agent",
  buildAnyway: "Build it anyway",
} as const;

/**
 * The two sources of the image of an agent with a Dockerfile (decision build-on-ratel). `Build on
 * Ratel` is the default: no secret and no workflow. `Build in your CI` keeps the CI block above.
 */
export const IMAGE_SOURCE_WORDS = {
  heading: "Image source",
  ratelBuild: "Build on Ratel",
  ratelBuildLine: (dockerfile: string) => `Ratel builds ${dockerfile} at each commit. No CI setup.`,
  ci: "Build in your CI",
  ciLine: "Your CI runs ratel push --ci. Use it for private dependencies.",
  startBuild: "Build the image",
} as const;

export function sandboxEntryWords(builderAvailable: boolean): SandboxEntryWords {
  return builderAvailable ? WITH_BUILDER : WITHOUT_BUILDER;
}

/**
 * The `New sandbox` entry of the list. Null: GitHub cannot be connected here (no connection and
 * no GitHub App), so the button shows only the push steps.
 */
export type SandboxCreateEntry = { kind: "wizard"; href: string } | null;

/**
 * The entry of the list. The wizard opens at the list of the agents and the MCP servers;
 * its Repository step connects GitHub when no account is connected. Pure: the page reads the connection.
 */
export function sandboxCreateEntry(input: {
  connected: boolean;
  /** The App's install address, or null: no GitHub App on this server. */
  installUrl: string | null;
  wizardHref: string;
}): SandboxCreateEntry {
  if (!input.connected && !input.installUrl) return null;
  return { kind: "wizard", href: input.wizardHref };
}

/**
 * The line under `Simulated`: with a builder what it is; with a Ratel Cloud key and the setting
 * off, what turns it on; without either, where it is. In Ratel Cloud with no builder (`inCloud`),
 * nothing that the person does turns it on.
 */
export function simulatedOptionLine(
  builderAvailable: boolean,
  consentNeeded = false,
  inCloud = false,
): string {
  if (builderAvailable) return "Ratel builds it from the code and the traces.";
  if (consentNeeded) {
    return "Ratel Cloud builds it from your code and traces. Turn on Ratel Cloud for this project first.";
  }
  return inCloud
    ? "Ratel builds it from your code and traces. Not available yet."
    : "Ratel builds it from your code and traces. Part of Ratel Cloud.";
}

/** The words of the Ratel Cloud block under `Simulated` when the project's setting is off. */
export const RATEL_CLOUD_CONSENT_WORDS = {
  heading: "Ratel Cloud",
  turnOn: "Turn on Ratel Cloud for this project",
  on: "Ratel Cloud is on for this project.",
} as const;
