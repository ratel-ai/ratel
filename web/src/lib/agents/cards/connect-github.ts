import { and, eq, sql } from "drizzle-orm";
import { agentSetupCardDismissals } from "@/lib/agents/schema";
import type { AgentSubject } from "@/lib/agents/threads/actions";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import { organizationGithubInstallations } from "@/lib/views/repositories/schema";
import type { CardView } from "./list";
import type { ApproverRights } from "./rights";

/**
 * Ratel's own card in "Needs you": connect GitHub. No agent made it and no row holds it: it is
 * computed when a member's list is read, so it goes as soon as the organization has an
 * installation, it never reaches Slack and it takes nothing from the project's daily cap.
 *
 * Only a member who can act on it gets it: an admin (who links repositories, as in the
 * onboarding's GitHub step), on an install with its GitHub App, outside a sample project and a
 * support session, once the project has traces: before them the setup guide stands alone. The connection is for the whole organization, so a dismiss is too: it lasts for
 * that member in each of the organization's projects (`agent_setup_card_dismissals`).
 */

/** Fixed, so MCP and a dismiss that waits for its Undo name the card as any other. */
export const CONNECT_GITHUB_CARD_ID = "9170b0c4-0000-4000-8000-000000000001";

/** The card's key in `agent_setup_card_dismissals`. */
const CARD = "connect_github";

/** What applies to the card: the member's own dismiss. */
export const SETUP_CARD_REFUSAL =
  "This card has nothing to accept or defer. Skip it, or a person connects GitHub in Settings > Repositories.";

/** The setup card of a member, for the card actions and the lists. */
export interface SetupCard {
  id: string;
  /** The card, also one the member dismissed (`myState`); null when it is not for them now. */
  read(subject: AgentSubject): Promise<CardView | null>;
  dismiss(subject: AgentSubject): Promise<void>;
}

export interface ConnectGitHubDeps {
  /** The member's rights in the organization, as their surface knows them. */
  rights(subject: AgentSubject): Promise<ApproverRights | null>;
  /** A support session connects nothing. */
  restricted(): Promise<boolean>;
  /** This install has its GitHub App, so there is something to connect. */
  appReady(): Promise<boolean>;
}

export function connectGitHubCard(
  db: ReturnType<typeof getDb>,
  deps: ConnectGitHubDeps,
): SetupCard {
  return {
    id: CONNECT_GITHUB_CARD_ID,

    async read(subject) {
      const [rights, restricted, ready] = await Promise.all([
        deps.rights(subject),
        deps.restricted(),
        deps.appReady(),
      ]);
      // A project key has no person who can go through GitHub's pages.
      if (rights?.kind !== "member" || rights.role !== "admin" || restricted || !ready) return null;
      const dismissals = agentSetupCardDismissals;
      const [facts] = await db
        .select({
          createdAt: projects.createdAt,
          isDemo: projects.isDemo,
          // Set when the project's first traces are read into turns: on the row, so no scan.
          hasTraces: sql<boolean>`${projects.traceTurnsBuiltThrough} is not null`,
          connected: sql<boolean>`exists (select 1 from ${organizationGithubInstallations} where ${organizationGithubInstallations.organizationId} = ${subject.organizationId})`,
          dismissed: sql<boolean>`exists (select 1 from ${dismissals} where ${and(
            eq(dismissals.organizationId, subject.organizationId),
            eq(dismissals.userId, subject.actor),
            eq(dismissals.card, CARD),
          )})`,
        })
        .from(projects)
        .where(eq(projects.id, subject.projectId));
      if (!facts || facts.isDemo || !facts.hasTraces || facts.connected) return null;
      return cardOf(subject, facts);
    },

    async dismiss(subject) {
      await db
        .insert(agentSetupCardDismissals)
        .values({ organizationId: subject.organizationId, userId: subject.actor, card: CARD })
        .onConflictDoNothing();
    },
  };
}

function cardOf(subject: AgentSubject, facts: { createdAt: Date; dismissed: boolean }): CardView {
  return {
    id: CONNECT_GITHUB_CARD_ID,
    projectId: subject.projectId,
    organizationId: subject.organizationId,
    agent: "project",
    kind: "notification",
    status: "open",
    outcome: null,
    severity: "info",
    title: "Connect GitHub",
    summary:
      "Link the repositories of your agents. Ratel finds the agents in the code and shows the commit behind a trace.",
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
    privateTo: subject.actor,
    createdAt: facts.createdAt,
    updatedAt: facts.createdAt,
    origin: null,
    myState: facts.dismissed ? { status: "skipped", deferredUntil: null } : null,
    actions: ["skip"],
    links: [],
    setup: {
      id: CARD,
      label: "Connect GitHub",
      href: `${projectSettingsRoot(subject.projectId)}/repositories`,
    },
  };
}
