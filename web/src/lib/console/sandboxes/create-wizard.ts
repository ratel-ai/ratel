import type { EvalTarget } from "@/lib/views/eval-targets/targets";
import { mcpServerHref, newSandboxEvalHref } from "@/lib/views/evals/paths";

/**
 * The wizard that starts "New sandbox" and "New eval": its steps, their addresses and the choices
 * that the query carries, so a reload and the Back button keep them. The first step (`agent`) lists
 * each agent and each MCP server that Ratel found. A server leaves the wizard for its own page.
 * `repository` is a side step that adds a repository to the list. Pure, for the tests.
 */

export const WIZARD_STEPS = ["agent", "sandbox", "build"] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number] | "repository";

export const STEP_LABELS: Record<WizardStep, string> = {
  repository: "Repository",
  agent: "Agent or server",
  sandbox: "Sandbox",
  build: "Build",
};

/** What the person came to make: the words of the first step and its way out follow it. */
export type WizardGoal = "sandbox" | "eval";

export type SandboxChoice = "simulated" | "image";

/**
 * What the person chose so far. `repo` on the first step: only the targets of this repository.
 * `since`: when Ratel started to read that repository, in ms.
 */
export type WizardChoices = {
  goal: WizardGoal;
  repo: number | null;
  agent: string | null;
  path: SandboxChoice | null;
  since: number | null;
};

type Search = Record<string, string | readonly string[] | undefined>;

/**
 * The wizard's root: `/project/<id>/sandbox-builds/new`. Not under `/sandboxes/`: there a segment
 * is a sandbox's name, and `new` is a valid one.
 */
export function wizardRoot(projectId: string): string {
  return `/project/${projectId}/sandbox-builds/new`;
}

/**
 * The paths the Sandbox step offers, the one it selects first, the paths it shows as disabled
 * rows (the edition does not have them), and the paths that need the project's setting
 * `Use Ratel Cloud for simulated sandboxes` first.
 */
export type SandboxOptions = {
  paths: SandboxChoice[];
  proposed: SandboxChoice;
  disabled: SandboxChoice[];
  needsConsent: SandboxChoice[];
};

/**
 * What the Sandbox step offers. With a builder (`sandboxBuilderAvailable`) both paths and the
 * proposed one. With a Ratel Cloud key and the project's setting off (`consentNeeded`), both
 * paths too, and `Simulated` asks to turn Ratel Cloud on for the project. Without either (the
 * open-source edition with no key) only `Your image`, and `Simulated` as a disabled row that says
 * it is part of Ratel Cloud.
 */
export function sandboxOptions(
  proposed: SandboxChoice,
  builderAvailable: boolean,
  consentNeeded = false,
): SandboxOptions {
  if (builderAvailable) {
    return { paths: ["simulated", "image"], proposed, disabled: [], needsConsent: [] };
  }
  if (consentNeeded) {
    return { paths: ["simulated", "image"], proposed, disabled: [], needsConsent: ["simulated"] };
  }
  return { paths: ["image"], proposed: "image", disabled: ["simulated"], needsConsent: [] };
}

/** The address of one step with the choices made, in step order. */
export function wizardHref(
  projectId: string,
  step: WizardStep,
  choices: Partial<WizardChoices> = {},
): string {
  const query = new URLSearchParams();
  if (choices.goal === "eval") query.set("for", "eval");
  if (choices.repo != null) query.set("repo", String(choices.repo));
  if (choices.agent) query.set("agent", choices.agent);
  if (choices.path) query.set("path", choices.path);
  if (choices.since != null) query.set("since", String(choices.since));
  const text = query.toString();
  return `${wizardRoot(projectId)}/${step}${text ? `?${text}` : ""}`;
}

/**
 * Where a person goes who chose a target: a server has its own page. An agent goes to the Sandbox
 * step, or straight to a new eval when that is the goal and its sandbox is ready.
 */
export function targetHref(
  projectId: string,
  target: Pick<EvalTarget, "kind" | "id" | "repositoryId" | "sandbox">,
  goal: WizardGoal,
): string {
  if (target.kind === "mcp_server") return mcpServerHref(projectId, target.id);
  return goal === "eval" && target.sandbox !== null
    ? newSandboxEvalHref(projectId, target.sandbox)
    : wizardHref(projectId, "sandbox", { goal, repo: target.repositoryId, agent: target.id });
}

/** The page of one build: its stages, its status and the notify card. */
export function buildPageHref(projectId: string, buildId: string): string {
  return `/project/${projectId}/sandbox-builds/${encodeURIComponent(buildId)}`;
}

/** The step of a path segment, or null for an unknown one. */
export function parseStep(segment: string): WizardStep | null {
  return Object.hasOwn(STEP_LABELS, segment) ? (segment as WizardStep) : null;
}

/** The choices of the query; a malformed value counts as not chosen. */
export function parseChoices(search: Search): WizardChoices {
  const first = (key: string) => {
    const value = search[key];
    return typeof value === "string" ? value : value?.[0];
  };
  const repo = Number(first("repo"));
  const since = Number(first("since"));
  const path = first("path");
  const agent = first("agent");
  return {
    goal: wizardGoal(first("for")),
    repo: Number.isSafeInteger(repo) && repo > 0 ? repo : null,
    agent: agent && /^[0-9a-f-]{36}$/i.test(agent) ? agent : null,
    path: path === "simulated" || path === "image" ? path : null,
    since: Number.isSafeInteger(since) && since > 0 ? since : null,
  };
}

/** What the wizard makes, from `?for=`. */
export function wizardGoal(value: string | null | undefined): WizardGoal {
  return value === "eval" ? "eval" : "sandbox";
}

/**
 * The step to show: the asked one, or the first earlier step whose choice is missing. A sandbox
 * step needs an agent with its repository, and a build step a sandbox choice too.
 */
export function reachableStep(asked: WizardStep, choices: WizardChoices): WizardStep {
  if (asked === "repository" || asked === "agent") return asked;
  if (choices.repo === null || choices.agent === null) return "agent";
  return asked === "build" && choices.path === null ? "sandbox" : asked;
}

/** The trail: each step with its state; a done step links back with the choices made before it. */
export function wizardTrail(
  projectId: string,
  current: WizardStep,
  choices: WizardChoices,
): Array<{
  step: WizardStep;
  label: string;
  state: "done" | "current" | "todo";
  href: string | null;
}> {
  const steps: readonly WizardStep[] =
    current === "repository" ? ["agent", "repository"] : WIZARD_STEPS;
  const index = steps.indexOf(current);
  return steps.map((step, i) => ({
    step,
    label: STEP_LABELS[step],
    state: i < index ? "done" : i === index ? "current" : "todo",
    href: i < index ? wizardHref(projectId, step, choicesBefore(step, choices)) : null,
  }));
}

function choicesBefore(step: WizardStep, choices: WizardChoices): Partial<WizardChoices> {
  const { goal, repo, agent } = choices;
  return step === "agent" || step === "repository" ? { goal } : { goal, repo, agent };
}
