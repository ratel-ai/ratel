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

export function sandboxEntryWords(builderAvailable: boolean): SandboxEntryWords {
  return builderAvailable ? WITH_BUILDER : WITHOUT_BUILDER;
}
