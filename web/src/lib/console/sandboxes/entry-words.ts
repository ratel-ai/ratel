/**
 * The words of the way into the Sandboxes wizard (decision no-builder-wording). A simulated
 * sandbox needs the edition's builder (`sandboxBuilderAvailable`, a Ratel Cloud feature): without
 * it no page offers a simulated agent. Pure, for the tests.
 */

export type SandboxEntryWords = {
  /** The wizard's page title. */
  wizardTitle: string;
  /** The line under `Connect a GitHub repository` in the `New sandbox` choice. */
  githubLine: string;
  /** The button of Settings > Repositories before the first agent. */
  firstAgent: string;
};

/**
 * The way into a new sandbox with `githubRepositories` on (decision sandbox-entry-choice): one
 * `New sandbox` button that opens a choice of two equal options. GitHub is not required.
 */
export const NEW_SANDBOX_WORDS = {
  button: "New sandbox",
  choiceLine: "A sandbox runs the image of your agent. GitHub is not required.",
  pushImage: "Push your image",
  pushImageLine: "Run ratel push from the folder of your agent.",
  connectRepository: "Connect a GitHub repository",
  emptyState: "Push your image with ratel push, or connect a GitHub repository.",
} as const;

const WITH_BUILDER: SandboxEntryWords = {
  wizardTitle: "Create simulated agent",
  githubLine: "Ratel finds your agents and makes a simulated agent or uses your image.",
  firstAgent: "Build your first simulated agent",
};

const WITHOUT_BUILDER: SandboxEntryWords = {
  wizardTitle: "Add agent from GitHub",
  githubLine: "Ratel finds the agents in your code and sets up their sandbox.",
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
 * The `New sandbox` entry of the list. Null: the flag is off, or GitHub cannot be connected here
 * (no connection and no GitHub App), so the button shows only the push steps.
 */
export type SandboxCreateEntry = { kind: "wizard"; href: string } | null;

/**
 * The entry of the list. A wizard opens at the Repository step, which connects GitHub when no
 * account is connected. Pure: the page reads the flag and the connection.
 */
export function sandboxCreateEntry(input: {
  enabled: boolean;
  connected: boolean;
  /** The App's install address, or null: no GitHub App on this server. */
  installUrl: string | null;
  wizardHref: string;
}): SandboxCreateEntry {
  if (!input.enabled) return null;
  if (!input.connected && !input.installUrl) return null;
  return { kind: "wizard", href: input.wizardHref };
}

/**
 * The line under `Simulated`: with a builder what it is; with a Ratel Cloud key and the setting
 * off, what turns it on; without either, where it is.
 */
export function simulatedOptionLine(builderAvailable: boolean, consentNeeded = false): string {
  if (builderAvailable) return "Ratel builds it from the code and the traces.";
  if (consentNeeded) {
    return "Ratel Cloud builds it from your code and traces. Turn on Ratel Cloud for this project first.";
  }
  return "Ratel builds it from your code and traces. Part of Ratel Cloud.";
}

/** The words of the Ratel Cloud block under `Simulated` when the project's setting is off. */
export const RATEL_CLOUD_CONSENT_WORDS = {
  heading: "Ratel Cloud",
  turnOn: "Turn on Ratel Cloud for this project",
  on: "Ratel Cloud is on for this project.",
} as const;
