import type { Organization, OrgRole } from "@/lib/contracts/session";

/**
 * The onboarding as a plan of steps (ADR-0040). The core has one list, and an edition gives a
 * function that takes it and returns the plan to use: it can change the order, remove a step, add
 * its own, replace one, move one between the two places, and add a help card or a card that is not
 * part of the count. The components of its steps are in `EditionUi.OnboardingCards`; the fields
 * that it adds to the welcome card are `EditionUi.OnboardingWelcomeFields`.
 *
 * A plan that is wrong is never shown: the core then uses its own plan and reports the problem. A
 * step that throws, or gives no answer in time, is left out. A person always has a way on.
 *
 * The page before the project shows the count ("1 of 5"), so it asks each `step` of `cards` too, with
 * `place: "cards"` and `project: null`. A step that needs the project to answer can throw: it is
 * counted then. `hidden` takes it out of the count, so answer `hidden` only when the step will not
 * apply to this person after the project is made. The page waits for a slow answer.
 *
 * The contract changes by addition only.
 */

/** Where a step shows: at `/onboarding`, before the project exists, or as a card on the Overview. */
export type OnboardingPlace = "before" | "cards";

/**
 * - `step`: a part of the setup. It is in the count ("2 of 4"), and one is in front at a time.
 * - `help`: opens from a link on the card of `helps`, in its place, and closes back to it.
 * - `extra`: not in the count; it comes last in the pile while its reading says `todo`.
 */
export type OnboardingRole = "step" | "help" | "extra";

export type OnboardingPlanItem = {
  /** Lower case letters, digits, `_`, `-` and `.`. An edition prefixes its own: `cloud.plan`. */
  id: string;
  /** The places that the step supports. For a step of the core, the core's own list decides. */
  places: readonly OnboardingPlace[];
  /** `step` when absent. */
  role?: OnboardingRole;
  /** For `help`: the id of the card that has the link. */
  helps?: string;
  /** The card waits until the project has a run; until then the next one can be in front. */
  needsRun?: boolean;
};

export type OnboardingPlan = {
  /** In order. `name` makes the project, so it is always here, and last. */
  before: readonly OnboardingPlanItem[];
  /** In order. */
  cards: readonly OnboardingPlanItem[];
};

/** The steps of the core. `name` is the welcome card. */
export const CORE_ONBOARDING_STEPS = ["name", "github", "traces", "first_run", "watch"] as const;
export type CoreOnboardingStepId = (typeof CORE_ONBOARDING_STEPS)[number];

/** The badger on the strip of a card; `null` is the strip and its disc alone. */
export type OnboardingPose =
  | "waving"
  | "searching"
  | "tangled"
  | "celebration"
  | "construction"
  | "sleeping";

export type OnboardingCardWords = {
  /** The line over the title, one or two short words each: `["Setup", "Tracing"]`. */
  topic: readonly [string] | readonly [string, string];
  title: string;
  /** One or two short sentences. */
  text: string;
  pose?: OnboardingPose | null;
  /** The primary button as a link. A step with more to do gives `Actions` in `EditionUi`. */
  primary?: { label: string; href: string };
  /** The quiet button, which skips the step: "Not now" when absent, none when null. */
  quiet?: string | null;
  /** For `help`: the words of the link on the card that it helps. */
  link?: string;
};

export type OnboardingStepReading =
  /** Not for this person, or not now: the step is not shown and not counted. */
  { state: "hidden" } | { state: "done" | "running" | "todo"; card: OnboardingCardWords };

/** The last fix of the project that shipped. */
export type OnboardingShippedFix = {
  id: string;
  title: string;
  /** ISO 8601. */
  shippedAt: string;
  /** What it changed, as the Fixes page says it; null while it is not measured. */
  measured: string | null;
  /** The measured result as figures; null while it is not measured. */
  result?: {
    verdict: "working" | "better" | "same" | "worse" | "early";
    /** The two figures as the Fixes page says them. */
    before: string | null;
    since: string | null;
    /** What the figures count: "times a week", or the measure of the fix's target. */
    unit: string | null;
  } | null;
};

/** What the core lends a step to decide from. */
export type OnboardingFacts = {
  place: OnboardingPlace;
  /** The edition may read its wider row. */
  organization: Organization;
  /** Who looks. Null for an API key, which has no person. */
  member: { externalId: string; role: OrgRole } | null;
  /** Null before the project exists, also for a step of `cards` that is asked for the count. */
  project: { id: string; name: string } | null;
  /** The project has a run of its own: the console's test trace is not one. */
  hasRun: boolean;
  /** Minutes since the project was made; null before it exists. */
  minutesSinceCreation: number | null;
  /** Read when it is asked for, one time for all the steps. */
  lastShippedFix(): Promise<OnboardingShippedFix | null>;
};

export type EditionOnboardingStep = {
  /** The state and the words. The core stores a skip, so a step does not answer it. */
  read(facts: OnboardingFacts): Promise<OnboardingStepReading>;
};

export type OnboardingWelcomeInput = {
  organization: Organization;
  /** The person's stable id (`SessionUser.externalId`). */
  externalId: string;
  /** What the edition's fields hold, by the name of the input. Never the core's own fields. */
  values: Readonly<Record<string, string>>;
};

export type OnboardingPlanPort = {
  /** The plan to use, from the plan of the core. Pure and fast: it runs on each read. */
  plan?(core: OnboardingPlan): OnboardingPlan;
  /** The edition's steps by id. The id of a core step replaces that step. */
  steps?: Readonly<Record<string, EditionOnboardingStep>>;
  /**
   * Before the project is made. A refusal shows under the form, and nothing is made. It is a rule
   * of the form, not a permission: MCP makes a project without it. An error lets the creation go on.
   */
  checkWelcome?(
    input: OnboardingWelcomeInput,
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  /** After the project is made, to keep what the fields hold. An error changes nothing. */
  projectCreated?(
    input: OnboardingWelcomeInput & { project: { id: string; name: string } },
  ): Promise<void>;
};

/** What a component of an edition's step gets. Plain data: it crosses to the browser. */
export type OnboardingCardProps = {
  stepId: string;
  place: OnboardingPlace;
  organization: { id: string; slug: string };
  project: { id: string; name: string } | null;
  hasRun: boolean;
};
