import {
  type OnboardingFacts as FlowFacts,
  ONBOARDING_STEPS,
  type StepState,
} from "@/lib/console/onboarding/flow/steps";
import type {
  OnboardingCardWords,
  OnboardingFacts,
  OnboardingPlan,
  OnboardingPlanItem,
  OnboardingPlanPort,
  OnboardingRole,
  OnboardingShippedFix,
  OnboardingStepReading,
} from "@/lib/contracts/onboarding-plan";
import type { Organization, OrgRole } from "@/lib/contracts/session";
import { CORE_WORDS, isCoreStep, STEPS_OF_CARD } from "./core";
import { inTime, NoAnswerInTime } from "./in-time";
import { SETUP_COMPLETE, SETUP_ESTABLISHED } from "./marks";
import { resolvePlan } from "./resolve";

/**
 * The setup of a project for one person: which cards it has, the state of each and the one in
 * front. The Overview, the floating agent and MCP read this one answer (`readSetup`), so they
 * never disagree. The welcome page reads the steps before the project the same way (`readBefore`).
 */

export type SetupStep = {
  id: string;
  role: OnboardingRole;
  state: StepState;
  words: OnboardingCardWords;
  /** The steps of `onboarding_status` that its skip stores: its own id for a step of an edition. */
  covers: readonly string[];
  /** The edition gives the step: also one that it put in the place of a core step. */
  edition: boolean;
  /** For a help card: the card that has its link. */
  helps?: string;
};

export type Setup = {
  /** How many steps of the plan come before the project: the person did each one, or put it off. */
  before: number;
  /** The cards of the count that apply to this person, in the order of the plan. */
  cards: SetupStep[];
  /** The card to do now; null when the setup is over, or waits for the first run. */
  front: SetupStep | null;
  /** The place of the front card in the count, from one; 0 with none. */
  index: number;
  total: number;
  /** Opens in the place of the front card. */
  help: SetupStep | null;
  /** Cards that are not in the count, last in the pile. */
  extras: SetupStep[];
  hasRun: boolean;
  /** The setup is complete, now or before: its cards never come back. */
  over: boolean;
  /** A counted step of the edition gave no answer: it can still be to do. */
  unread: boolean;
  /** The project had runs before the setup had cards. */
  established: boolean;
};

/** The place in the setup as a person reads it ("2 of 5"), with the state of each step in order. */
export type SetupCount = { index: number; total: number; states: StepState[] };

export type SetupInput = {
  project: { id: string; name: string; createdAt: Date; isDemo: boolean };
  organization: Organization;
  /** Null for an API key: the setup is then the one of an admin. */
  member: { externalId: string; role: OrgRole } | null;
  /** A support session sets nothing up. */
  restricted: boolean;
};

export type SetupDeps = {
  port?: OnboardingPlanPort;
  /** The steps that the cards settle, from the project's data (`readers.ts`). */
  facts(project: { id: string; organizationId: string }): Promise<FlowFacts>;
  skipped(projectId: string): Promise<string[]>;
  /** The project has a run that is not the console's test trace. */
  hasRun(projectId: string): Promise<boolean>;
  /** The words of the first run's card, from the run; null when it cannot be read. */
  firstRunWords(projectId: string): Promise<OnboardingCardWords | null>;
  /** This member said no to GitHub for the whole organization. */
  githubDismissed(organizationId: string, externalId: string): Promise<boolean>;
  lastShippedFix(projectId: string): Promise<OnboardingShippedFix | null>;
  /** Keep that the setup is complete. */
  complete(projectId: string): Promise<void>;
  /** A plan or a step of the edition that is wrong. */
  report(problem: string): void;
  now(): Date;
};

export type BeforeInput = Pick<SetupInput, "organization" | "member" | "restricted"> & {
  /** Count the cards that come after the project too. */
  counts: boolean;
};

/** What the steps before the project need; there is no project to read. */
export type BeforeDeps = Pick<SetupDeps, "port" | "report" | "githubDismissed"> & {
  /** This install has its GitHub App, so there is something to connect. */
  githubReady(): Promise<boolean>;
};

export const NO_SETUP: Setup = {
  before: 1,
  cards: [],
  front: null,
  index: 0,
  total: 0,
  help: null,
  extras: [],
  hasRun: true,
  over: true,
  unread: false,
  established: false,
};

/** The count of a setup, from the steps before the project: those are over when a card shows. */
export function setupCount({ before, index, total, cards }: Setup): SetupCount {
  return {
    index: before + index,
    total: before + total,
    states: [...Array<StepState>(before).fill("done"), ...cards.map(({ state }) => state)],
  };
}

/** The setup of a project for one person. A sample project has none. */
export async function readSetup(input: SetupInput, deps: SetupDeps): Promise<Setup> {
  const { project, organization, member } = input;
  if (project.isDemo) return NO_SETUP;
  const plan = planOf(deps);
  const marks = new Set(await deps.skipped(project.id));
  const over = marks.has(SETUP_COMPLETE) || marks.has(SETUP_ESTABLISHED);
  const counted = over ? [] : plan.cards.filter(({ role = "step" }) => role === "step");
  const others = plan.cards.filter(({ role }) => role === "extra" || (role === "help" && !over));
  if (over && others.length === 0) {
    return { ...NO_SETUP, established: marks.has(SETUP_ESTABLISHED) };
  }
  const core = counted.some(({ id }) => isCoreStep(id) && !deps.port?.steps?.[id]);
  // Together: a slow one does not wait for another.
  const [facts, hasRun, dismissed] = await Promise.all([
    core ? deps.facts({ id: project.id, organizationId: organization.id }) : ({} as FlowFacts),
    deps.hasRun(project.id),
    member && core ? deps.githubDismissed(organization.id, member.externalId) : false,
  ]);
  const mayLink = isLinker(input) && !dismissed;
  const lent = lend(input, deps, hasRun);

  // A step that gave no answer may still be to do: the setup is not complete without it.
  let unread = false;
  const read = async (item: OnboardingPlanItem): Promise<SetupStep | null> => {
    const step = deps.port?.steps?.[item.id]
      ? await editionStep(item, deps, lent, marks)
      : coreStep(item.id, facts, marks);
    if (step === UNREAD) {
      unread ||= (item.role ?? "step") === "step";
      return null;
    }
    return step?.id === "github" && !step.edition && !mayLink ? null : step;
  };
  const [cards, rest] = await Promise.all([
    Promise.all(counted.map(read)).then(present),
    Promise.all(others.map(read)).then(present),
  ]);
  const waits = new Set(
    hasRun ? [] : counted.flatMap(({ id, needsRun }) => (needsRun ? [id] : [])),
  );
  const front =
    cards.find(({ id, state }) => state === "todo" && !waits.has(id)) ??
    // Every other card waits for a run: the way to send one stays, also for who put it off.
    (cards.some(({ id, state }) => state === "todo" && waits.has(id))
      ? (cards.find(({ id }) => id === "traces") ?? null)
      : null);
  const complete = !over && !unread && cards.length > 0 && cards.every(settled);
  // Complete for this person, but an admin still has GitHub to answer: it is kept only for all. A
  // "no" to GitHub is of one admin, so it does not answer for the others.
  const askAdmin =
    counted.some(({ id }) => id === "github") &&
    !mayLink &&
    facts.github === "todo" &&
    !marks.has("github") &&
    !cards.some(({ id }) => id === "github");
  if (complete && !askAdmin && !input.restricted) {
    await deps
      .complete(project.id)
      .catch(() => deps.report("The end of a setup could not be stored."));
  }
  const words =
    front?.id === "first_run" && !front.edition ? await deps.firstRunWords(project.id) : null;
  const shown = front && words ? { ...front, words } : front;
  const todo = (step: SetupStep) => step.state === "todo";
  return {
    before: plan.before.length,
    cards: cards.map((step) => (shown && step.id === shown.id ? shown : step)),
    front: shown,
    index: shown ? cards.findIndex(({ id }) => id === shown.id) + 1 : 0,
    total: cards.length,
    help:
      rest.find((step) => step.role === "help" && step.helps === shown?.id && todo(step)) ?? null,
    extras: rest.filter((step) => step.role === "extra" && todo(step)),
    hasRun,
    over: over || complete,
    unread,
    established: marks.has(SETUP_ESTABLISHED),
  };
}

/**
 * The step to show at `/onboarding`: the first one before the project that is to do, `name` at the
 * end. `passed` are the ones the person put off on this visit: there is no project to keep it on.
 * With `counts` the total goes on to the cards that the project will have for this person. That asks
 * the edition's cards before the project exists, so only a look that shows the count wants it.
 */
export async function readBefore(
  input: BeforeInput,
  passed: readonly string[],
  deps: BeforeDeps,
): Promise<{ step: SetupStep } & SetupCount> {
  const plan = planOf(deps);
  const lent: OnboardingFacts = {
    place: "before",
    organization: input.organization,
    member: input.member,
    project: null,
    hasRun: false,
    minutesSinceCreation: null,
    lastShippedFix: async () => null,
  };
  const [read, toCome] = await Promise.all([
    Promise.all(
      plan.before.map((item) =>
        deps.port?.steps?.[item.id] && item.id !== "name"
          ? editionStep(item, deps, lent, new Set(passed))
          : NAME,
      ),
    ),
    input.counts ? cardsToCome(plan, input, { ...lent, place: "cards" }, deps) : [],
  ]);
  const steps = present(read.map((step) => (step === UNREAD ? null : step)));
  const step = steps.find(({ state }) => state === "todo") ?? NAME;
  return {
    step,
    index: steps.indexOf(step) + 1,
    total: steps.length + toCome.length,
    states: [...steps.map(({ state }) => state), ...toCome],
  };
}

/** The state of each card of the count that a new project will have for this person. */
async function cardsToCome(
  plan: OnboardingPlan,
  input: BeforeInput,
  facts: OnboardingFacts,
  deps: BeforeDeps,
): Promise<StepState[]> {
  const { organization, member } = input;
  const states = await Promise.all(
    plan.cards
      .filter(({ role = "step" }) => role === "step")
      .map(async (item): Promise<StepState | null> => {
        if (deps.port?.steps?.[item.id]) {
          // A step may need the project to answer: it is counted then. Only a slow one is a problem,
          // because the page waits for it.
          const step = await editionStep(item, deps, facts, new Set(), (error) => {
            if (!(error instanceof NoAnswerInTime)) return;
            deps.report(
              `The onboarding step ${item.id} gave no answer in time before the project.`,
            );
          });
          return step === UNREAD ? "todo" : (step?.state ?? null);
        }
        if (item.id !== "github") return "todo";
        if (!isLinker(input) || !(await deps.githubReady())) return null;
        return member && (await deps.githubDismissed(organization.id, member.externalId))
          ? null
          : "todo";
      }),
  );
  return states.flatMap((state) => state ?? []);
}

/** The steps that the cards of the count settle: one that comes back opens the setup again. */
export function countedSteps(port: OnboardingPlanPort | undefined): string[] {
  return resolvePlan(port)
    .plan.cards.filter(({ role = "step" }) => role === "step")
    .flatMap(({ id }): readonly string[] => (isCoreStep(id) ? STEPS_OF_CARD[id] : [id]));
}

/** Whether a step of `onboarding_status`, or one that the edition adds, can be skipped. */
export function skippableSteps(port: OnboardingPlanPort | undefined): string[] {
  const { plan } = resolvePlan(port);
  return [
    ...ONBOARDING_STEPS.filter((id) => id !== "name"),
    ...plan.cards.map(({ id }) => id).filter((id) => !isCoreStep(id)),
  ];
}

/**
 * The steps of `onboarding_status` in the order of the plan, then the ones that no card has. A core
 * card that the plan leaves out takes its steps with it: nobody asks for them.
 */
export function statusOrder(plan: OnboardingPlan): string[] {
  const carded = Object.values(STEPS_OF_CARD).flat();
  const planned = [...plan.before.filter(({ id }) => id === "name"), ...plan.cards]
    .filter(({ role = "step" }) => role === "step")
    .flatMap(({ id }): readonly string[] => (isCoreStep(id) ? STEPS_OF_CARD[id] : [id]));
  return [...planned, ...ONBOARDING_STEPS.filter((id) => !carded.includes(id))];
}

/** A step as `onboarding_status` lists it: the core's by its id, an edition's with its words. */
export type StatusStep = { id: string; state: StepState; words?: OnboardingCardWords };
export type StatusFlow = { steps: StatusStep[]; next: string | null; complete: boolean };

/**
 * The flow that an agent reads, with what the edition's plan changes: its own steps in their place,
 * and the state that its step gives in the place of a core one.
 */
export function statusFlow(
  flow: { steps: readonly { id: string; state: StepState }[] },
  setup: Setup | null,
  order: readonly string[],
): StatusFlow {
  const edition = new Map(
    (setup?.cards ?? [])
      .filter((step) => step.edition)
      .flatMap((step) => step.covers.map((id) => [id, step] as const)),
  );
  const core = new Map(flow.steps.map((step) => [step.id, step]));
  const steps = order.flatMap((id): StatusStep[] => {
    const ours = edition.get(id);
    if (ours) return [{ id, state: ours.state, words: ours.words }];
    const step = core.get(id);
    return step ? [{ id, state: step.state }] : [];
  });
  return {
    steps,
    next: steps.find(({ state }) => state === "todo")?.id ?? null,
    complete: steps.every(({ state }) => state === "done" || state === "skipped"),
  };
}

/** This person can link a repository. An API key reads the setup as an admin does. */
const isLinker = ({ member, restricted }: Pick<SetupInput, "member" | "restricted">) =>
  (!member || member.role === "admin") && !restricted;

const settled = ({ state }: SetupStep) => state !== "todo";
const present = (steps: readonly (SetupStep | null)[]) => steps.flatMap((step) => step ?? []);

const NAME: SetupStep = {
  id: "name",
  role: "step",
  state: "todo",
  words: CORE_WORDS.name,
  covers: ["name"],
  edition: false,
};

function planOf({ port, report }: Pick<SetupDeps, "port" | "report">): OnboardingPlan {
  const { plan, problem } = resolvePlan(port);
  if (problem) report(`The onboarding plan of the edition is not used. ${problem}`);
  return plan;
}

/** A card of the core, from the steps that it settles; null when it does not apply. */
function coreStep(id: string, facts: FlowFacts, skipped: ReadonlySet<string>): SetupStep | null {
  if (!isCoreStep(id)) return null;
  const covers = STEPS_OF_CARD[id];
  const read = covers.flatMap((step) => facts[step] ?? []);
  if (read.length === 0) return null;
  const state: StepState = read.includes("done")
    ? "done"
    : read.includes("running")
      ? "running"
      : covers.every((step) => skipped.has(step))
        ? "skipped"
        : "todo";
  return { id, role: "step", state, words: CORE_WORDS[id], covers, edition: false };
}

async function editionStep(
  item: OnboardingPlanItem,
  { port, report }: Pick<SetupDeps, "port" | "report">,
  facts: OnboardingFacts,
  skipped: ReadonlySet<string>,
  failed: (error: unknown) => void = (error) =>
    report(
      `The onboarding step ${item.id} is left out: ${error instanceof Error ? error.message : String(error)}`,
    ),
): Promise<SetupStep | null | typeof UNREAD> {
  try {
    const reading = await inTime(port?.steps?.[item.id]?.read(facts) ?? Promise.resolve(HIDDEN));
    if (reading.state === "hidden") return null;
    // Its own step's skips, so a step that replaces a core one is skipped as that one is.
    const covers = isCoreStep(item.id) ? STEPS_OF_CARD[item.id] : [item.id];
    const skip = reading.state === "todo" && covers.every((step) => skipped.has(step));
    return {
      id: item.id,
      role: item.role ?? "step",
      state: skip ? "skipped" : reading.state,
      words: reading.card,
      covers,
      edition: true,
      ...(item.helps ? { helps: item.helps } : {}),
    };
  } catch (error) {
    failed(error);
    return UNREAD;
  }
}

/** The step threw, or gave no answer in time. */
const UNREAD = "unread";

const HIDDEN: OnboardingStepReading = { state: "hidden" };

function lend(
  { project, organization, member }: SetupInput,
  deps: SetupDeps,
  hasRun: boolean,
): OnboardingFacts {
  let fix: Promise<OnboardingShippedFix | null> | null = null;
  return {
    place: "cards",
    organization,
    member,
    project: { id: project.id, name: project.name },
    hasRun,
    minutesSinceCreation: Math.max(
      0,
      Math.floor((deps.now().getTime() - project.createdAt.getTime()) / 60_000),
    ),
    lastShippedFix: () => {
      fix ??= deps.lastShippedFix(project.id);
      return fix;
    },
  };
}
