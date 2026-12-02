/**
 * The words of the way into the Sandboxes wizard (decision no-builder-wording). A simulated
 * sandbox needs the edition's builder (`sandboxBuilderAvailable`, a Ratel Cloud feature): without
 * it no page offers a simulated agent. Pure, for the tests.
 */

export type SandboxEntryWords = {
  /** The list's button. */
  create: string;
  /** The wizard's page title. */
  wizardTitle: string;
  /** The list's empty state. */
  emptyState: string;
  /** The button of Settings > Repositories before the first agent. */
  firstAgent: string;
};

const WITH_BUILDER: SandboxEntryWords = {
  create: "Create simulated agent",
  wizardTitle: "Create simulated agent",
  emptyState: "Create a simulated agent from your GitHub code, or push your agent with ratel push.",
  firstAgent: "Build your first simulated agent",
};

const WITHOUT_BUILDER: SandboxEntryWords = {
  create: "Add agent from GitHub",
  wizardTitle: "Add agent from GitHub",
  emptyState: "Add an agent from your GitHub code, or push your agent with ratel push.",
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

export function sandboxEntryWords(builderAvailable: boolean): SandboxEntryWords {
  return builderAvailable ? WITH_BUILDER : WITHOUT_BUILDER;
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
