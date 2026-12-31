import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { agentSetupCardDismissals } from "@/lib/agents/schema";
import type { AgentSubject } from "@/lib/agents/threads/actions";
import { projectRoot } from "@/lib/console/navigation";
import { onboardingSkippedSteps } from "@/lib/console/onboarding/flow/schema";
import type { Setup, SetupStep } from "@/lib/console/onboarding/plan/setup";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import type { NeedsYouSetup } from "@/lib/views/home/needs-you";
import { organizationGithubInstallations } from "@/lib/views/repositories/schema";
import type { CardView } from "./list";
import { cardShortId } from "./prompt";
import type { ApproverRights } from "./rights";

/**
 * Ratel's own cards in "Needs you": the setup card in front, and the cards of an edition that are
 * out of the count (ADR-0040). No agent made them and no row holds them: they are computed when a
 * member's list is read (`readSetup`), so each goes as soon as its step is done, none reaches
 * Slack and none takes from the project's daily cap. A skip is the step's own
 * (`onboarding_skip_step`), for the whole project.
 *
 * A project that had runs before the setup had cards has one offer, at the end of its list: connect
 * GitHub, for an admin on an install with its GitHub App and no installation. The connection is for
 * the whole organization, so its dismiss is too: it lasts for that member in each of the
 * organization's projects (`agent_setup_card_dismissals`).
 *
 * The other offers (`SetupOffer`, `cache-usage.ts`) come after it, once the setup is over: the setup
 * asks for one thing at a time.
 */

/** Fixed, so MCP and a dismiss that waits for its Undo name the card as any other. */
export const CONNECT_GITHUB_CARD_ID = "9170b0c4-0000-4000-8000-000000000001";

/** The key of the GitHub offer in `agent_setup_card_dismissals`, and its id in `setup.id`. */
export const CONNECT_GITHUB = "connect_github";

export const SETUP_CARD_REFUSAL =
  "This card has nothing to accept or defer. Skip it, or a person does its step on the project's Overview.";

/** The same for an offer whose button copies a prompt. */
export const SETUP_PROMPT_REFUSAL =
  "This card has nothing to accept or defer. Skip it, or follow its setup.prompt in the code of the agent.";

/** A card that is no step of the setup: it decides for itself when it shows, and keeps its dismiss. */
export interface SetupOffer {
  id: string;
  /** The card, also one that the member dismissed (`myState`); null when it is not for them now. */
  read(subject: AgentSubject): Promise<CardView | null>;
  dismiss(subject: AgentSubject): Promise<void>;
}

export interface SetupCards {
  /** The cards of the member's list, in order: the one in front, then the ones out of the count. */
  list(subject: AgentSubject): Promise<CardView[]>;
  /** The full id when a request names one of Ratel's own cards, by its full or its short id. */
  idOf(raw: unknown): string | null;
  /** One card, also one that was skipped (`myState`); null when it is not for them now. */
  read(subject: AgentSubject, cardId: string): Promise<CardView | null>;
  skip(subject: AgentSubject, cardId: string): Promise<void>;
}

export interface SetupCardsDeps {
  /** The setup of the project for this person (`readSetup`); null when they have none. */
  setup(subject: AgentSubject): Promise<Setup | null>;
  /** Every step that a card can have, in the plan of this deployment. */
  steps(): readonly string[];
  skipSteps(projectId: string, steps: readonly string[]): Promise<void>;
  /** The member's rights in the organization, as their surface knows them. */
  rights(subject: AgentSubject): Promise<ApproverRights | null>;
  /** A support session connects nothing. */
  restricted(): Promise<boolean>;
  /** This install has its GitHub App, so there is something to connect. */
  appReady(): Promise<boolean>;
  /** The offers of a project whose setup is over, in order. */
  offers?: readonly SetupOffer[];
}

/** The card id of a step. */
export function setupCardId(step: string): string {
  if (step === "github") return CONNECT_GITHUB_CARD_ID;
  const hash = createHash("sha256").update(`ratel.setup.${step}`).digest("hex");
  return `${hash.slice(0, 8)}-0000-4000-8000-${hash.slice(8, 20)}`;
}

export function setupCards(db: ReturnType<typeof getDb>, deps: SetupCardsDeps): SetupCards {
  const github = githubOffer(db, deps);
  const offers = deps.offers ?? [];
  const idOf = (raw: unknown) => {
    if (typeof raw !== "string") return null;
    const id = raw.toLowerCase();
    return (
      [...deps.steps().map(setupCardId), ...offers.map((offer) => offer.id)].find(
        (known) => id === known || id === cardShortId(known),
      ) ?? null
    );
  };
  return {
    idOf,

    async list(subject) {
      const setup = await deps.setup(subject);
      if (!setup) return [];
      const offered = await Promise.all([
        ...(setup.established ? [github.read(subject)] : []),
        // An offer that cannot be read is never worth the cards that wait for an answer.
        ...(setup.over
          ? offers.map((offer) =>
              loadOrFallback({
                operation: "setup_offer",
                distinctId: `project:${subject.projectId}`,
                fallback: null,
                load: () => offer.read(subject),
              }),
            )
          : []),
      ]);
      return [
        // In front it asks for the person, also when they put it off before.
        ...(setup.front ? [{ ...cardOf(subject, setup.front, setup), myState: null }] : []),
        ...setup.extras.map((step) => cardOf(subject, step, setup)),
        ...offered.flatMap((card) => (card && !card.myState ? [card] : [])),
      ];
    },

    async read(subject, cardId) {
      const setup = await deps.setup(subject);
      if (!setup) return null;
      if (setup.established && cardId === CONNECT_GITHUB_CARD_ID) return github.read(subject);
      const offer = offers.find(({ id }) => id === cardId);
      if (offer) return setup.over ? offer.read(subject) : null;
      const step = [...setup.cards, ...setup.extras].find(({ id }) => setupCardId(id) === cardId);
      return step && (step.state === "todo" || step.state === "skipped")
        ? cardOf(subject, step, setup)
        : null;
    },

    async skip(subject, cardId) {
      const setup = await deps.setup(subject);
      if (!setup) return;
      if (setup.established && cardId === CONNECT_GITHUB_CARD_ID) return github.dismiss(subject);
      const offer = offers.find(({ id }) => id === cardId);
      if (offer) return offer.dismiss(subject);
      const step = [...setup.cards, ...setup.extras].find(({ id }) => setupCardId(id) === cardId);
      if (step) await deps.skipSteps(subject.projectId, step.covers);
    },
  };
}

/** A step of the setup as a card of the list. Its own page draws more of it than these words. */
function cardOf(subject: AgentSubject, step: SetupStep, setup: Setup): CardView {
  const overview = projectRoot(subject.projectId);
  const counted = step.role === "step";
  return {
    ...OWN_CARD,
    id: setupCardId(step.id),
    projectId: subject.projectId,
    organizationId: subject.organizationId,
    title: step.words.title,
    summary: step.words.text,
    myState: step.state === "skipped" ? { status: "skipped", deferredUntil: null } : null,
    setup: {
      id: step.id === "github" ? CONNECT_GITHUB : step.id,
      label: "Open on Overview",
      href: overview,
      step: step.id,
      topic: [...step.words.topic],
      ...(counted && setup.index > 0
        ? {
            progress: {
              index: setup.index,
              total: setup.total,
              states: setup.cards.map(({ state }) => state),
            },
          }
        : {}),
    },
  };
}

/** What each of these cards is: open, for information, and with a skip as its only action. */
export const OWN_CARD = {
  agent: "project",
  kind: "notification",
  status: "open",
  outcome: null,
  severity: "info",
  why: null,
  evidence: [],
  visual: null,
  action: null,
  dedupeKey: null,
  threadId: null,
  runJobId: null,
  findings: 1,
  resolvedBy: null,
  resolvedByName: null,
  resolvedVia: null,
  resolvedAt: null,
  feedback: null,
  failure: null,
  result: null,
  privateTo: null,
  // Not a moment of the project: the card shows no age.
  createdAt: new Date(0),
  updatedAt: new Date(0),
  origin: null,
  actions: ["skip"],
  links: [],
} satisfies Omit<
  CardView,
  "id" | "projectId" | "organizationId" | "title" | "summary" | "myState" | "setup"
>;

/** The offer of a project that had runs before the setup had cards. */
function githubOffer(db: ReturnType<typeof getDb>, deps: SetupCardsDeps) {
  return {
    async read(subject: AgentSubject): Promise<CardView | null> {
      const [rights, restricted, ready] = await Promise.all([
        deps.rights(subject),
        deps.restricted(),
        deps.appReady(),
      ]);
      // A project key has no person who can go through GitHub's pages.
      if (rights?.kind !== "member" || rights.role !== "admin" || restricted || !ready) return null;
      const skipped = onboardingSkippedSteps;
      const [facts] = await db
        .select({
          connected: sql<boolean>`exists (select 1 from ${organizationGithubInstallations} where ${organizationGithubInstallations.organizationId} = ${subject.organizationId})`,
          dismissed: dismissedSql(subject, CONNECT_GITHUB),
          skipped: sql<boolean>`exists (select 1 from ${skipped} where ${and(
            eq(skipped.projectId, subject.projectId),
            eq(skipped.step, "github"),
          )})`,
        })
        .from(projects)
        .where(eq(projects.id, subject.projectId));
      if (!facts || facts.connected || facts.skipped) return null;
      const setup: NeedsYouSetup = {
        id: CONNECT_GITHUB,
        label: "Connect GitHub",
        href: `${projectSettingsRoot(subject.projectId)}/repositories`,
        step: "github",
        topic: ["Setup", "GitHub"],
      };
      return {
        ...OWN_CARD,
        id: CONNECT_GITHUB_CARD_ID,
        projectId: subject.projectId,
        organizationId: subject.organizationId,
        title: "Connect GitHub",
        summary:
          "Link the repositories of your agents. Ratel finds the agents in the code and shows the commit behind a trace.",
        myState: facts.dismissed ? { status: "skipped", deferredUntil: null } : null,
        setup,
      };
    },

    dismiss: (subject: AgentSubject) => dismissOffer(db, subject, CONNECT_GITHUB),
  };
}

/** Whether this member said no to GitHub for the whole organization. */
export async function githubDismissed(
  db: Pick<ReturnType<typeof getDb>, "select">,
  organizationId: string,
  userId: string,
): Promise<boolean> {
  const rows = await db
    .select({ card: agentSetupCardDismissals.card })
    .from(agentSetupCardDismissals)
    .where(dismissalOf(organizationId, userId, CONNECT_GITHUB))
    .limit(1);
  return rows.length > 0;
}

const dismissalOf = (organizationId: string, userId: string, card: string) =>
  and(
    eq(agentSetupCardDismissals.organizationId, organizationId),
    eq(agentSetupCardDismissals.userId, userId),
    eq(agentSetupCardDismissals.card, card),
  );

/** Whether the member dismissed the offer with this key in `agent_setup_card_dismissals`. */
export const dismissedSql = (subject: AgentSubject, card: string) =>
  sql<boolean>`exists (select 1 from ${agentSetupCardDismissals} where ${dismissalOf(subject.organizationId, subject.actor, card)})`;

export async function dismissOffer(
  db: ReturnType<typeof getDb>,
  subject: AgentSubject,
  card: string,
): Promise<void> {
  await db
    .insert(agentSetupCardDismissals)
    .values({ organizationId: subject.organizationId, userId: subject.actor, card })
    .onConflictDoNothing();
}
