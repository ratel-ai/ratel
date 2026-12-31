import {
  type BeforeCreateProjectInput,
  type ConsoleHookAnswer,
  type ConsoleHookOrganization,
  hasConsoleHook,
  runConsoleHook,
} from "@/lib/contracts/console-hooks";
import type { ProjectCapacity } from "@/lib/platform/projects/capacity";

/**
 * "New project" in the browser: an edition's hook answers first (`beforeCreateProject`), then the
 * console goes on. The server still refuses at the limit, and sends the person to the Projects
 * page with the reason.
 */

/** An organization's projects against its limit, as the browser gets it; null: no limit. */
export type ProjectUse = Pick<
  BeforeCreateProjectInput,
  "projectsInUse" | "projectLimit" | "atLimit"
>;

/** How long a refusal still belongs to the ask that the hook let through. */
const SAME_ASK_MS = 30_000;

/** The organization whose hook let an ask go on at the limit, and when. */
let letThrough: { organizationId: string; at: number } | null = null;

/** A person asks for a new project: `go` runs unless the hook handled it. */
export async function askForNewProject(
  organization: (ConsoleHookOrganization & { projectUse?: ProjectUse }) | undefined,
  go: () => void,
): Promise<void> {
  const input = organization?.projectUse && newProjectInput(organization, organization.projectUse);
  if (input && !(await mayGoOn(input))) return;
  go();
}

/**
 * A person arrived on the Projects page with the server's refusal. The hook runs, except when it
 * let this same ask go on a moment before.
 */
export async function answerRefusedProject(
  input: BeforeCreateProjectInput,
  now = Date.now(),
): Promise<ConsoleHookAnswer> {
  const asked = letThrough;
  letThrough = null;
  if (asked?.organizationId === input.organization.id && now - asked.at < SAME_ASK_MS)
    return "continue";
  return runConsoleHook("beforeCreateProject", input);
}

export function newProjectInput(
  { id, slug }: ConsoleHookOrganization,
  { projectsInUse, projectLimit, atLimit }: ProjectUse,
): BeforeCreateProjectInput {
  return { organization: { id, slug }, projectsInUse, projectLimit, atLimit };
}

export function projectUse({ used, limit, atCap }: ProjectCapacity): ProjectUse {
  return {
    projectsInUse: used,
    projectLimit: Number.isFinite(limit) ? limit : null,
    atLimit: atCap,
  };
}

async function mayGoOn(input: BeforeCreateProjectInput): Promise<boolean> {
  letThrough = null;
  if (!hasConsoleHook("beforeCreateProject")) return true;
  if ((await runConsoleHook("beforeCreateProject", input)) === "handled") return false;
  if (input.atLimit) letThrough = { organizationId: input.organization.id, at: Date.now() };
  return true;
}
