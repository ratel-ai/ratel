import { and, eq } from "drizzle-orm";
import { agentCards } from "@/lib/agents/schema";
import { type SampleCardState, sampleSeams } from "@/lib/console/onboarding/sample-seams";
import { sampleProjectSeeds } from "@/lib/console/onboarding/schema";
import { getDb } from "@/lib/platform/db/client";
import { listProjectsForOrganization } from "@/lib/platform/projects/queries";
import { seedSiteCopilotAgent, siteAgentId } from "./site-copilot";

/**
 * The sample project as the onboarding's sample step reads it: which project it is, and the
 * proposal card the step ends on (the alert on the tool that fails, `site-copilot.ts`). Loading
 * this module fills the onboarding's seams (`sample-seams.ts`), so the flow's model can read the
 * card and the provisioner can write the agent's rows without the console importing the agents.
 */

type Db = ReturnType<typeof getDb>;

/** The key of the proposal card in the demo rows (`planSiteCopilotAgent`). */
export const SAMPLE_CARD_KEY = "card:alert";

/** The id of the sample project's proposal card. */
export function sampleCardId(projectId: string): string {
  return siteAgentId(projectId, SAMPLE_CARD_KEY);
}

/** A card that is still to decide; every other status is a decision or an end. */
export function cardStateOf(status: string | null): SampleCardState {
  if (status === null) return null;
  return status === "open" || status === "applying" || status === "failed" ? "open" : "decided";
}

/**
 * How long a claimed seed may still be at work: the traces take a few seconds, the agent's rows
 * follow. Within it, a sample with no card yet is one that is being prepared, not one without.
 */
export const SAMPLE_PREPARING_MS = 3 * 60_000;

export type SampleReadDeps = {
  /** The organization's sample project: the oldest project marked as a demo. */
  sampleProjectId(organizationId: string): Promise<string | null>;
  cardStatus(projectId: string, cardId: string): Promise<string | null>;
  /** When the organization's one sample seed was claimed (`provision-sample.ts`); null: never. */
  seedClaimedAt(organizationId: string): Promise<Date | null>;
  now(): number;
};

const defaultDeps = (db: Db = getDb()): SampleReadDeps => ({
  sampleProjectId: async (organizationId) =>
    (await listProjectsForOrganization(organizationId)).find((project) => project.isDemo)?.id ??
    null,
  cardStatus: async (projectId, cardId) => {
    const [row] = await db
      .select({ status: agentCards.status })
      .from(agentCards)
      .where(and(eq(agentCards.projectId, projectId), eq(agentCards.id, cardId)))
      .limit(1);
    return row?.status ?? null;
  },
  seedClaimedAt: async (organizationId) => {
    const [row] = await db
      .select({ seededAt: sampleProjectSeeds.seededAt })
      .from(sampleProjectSeeds)
      .where(eq(sampleProjectSeeds.organizationId, organizationId))
      .limit(1);
    return row?.seededAt ?? null;
  },
  now: () => Date.now(),
});

/** The sample as the onboarding reads it. */
export type SampleRead = {
  /** Null while the seed has not made the project yet. */
  projectId: string | null;
  /** Null while the card is not written yet, or for a sample seeded before the cards. */
  cardId: string | null;
  card: SampleCardState;
  /** The seed is at work: the card is on its way, and reads as open. */
  preparing: boolean;
};

/**
 * The organization's sample project and the state of its proposal card; null with no sample. A
 * seed claimed a moment ago with no card yet is being prepared: its card reads as open, so the
 * flow keeps its sample step while the seed runs behind the naming step.
 */
export async function readSample(
  organizationId: string,
  deps: SampleReadDeps = defaultDeps(),
): Promise<SampleRead | null> {
  const projectId = await deps.sampleProjectId(organizationId);
  const cardId = projectId ? sampleCardId(projectId) : null;
  const status = projectId && cardId ? await deps.cardStatus(projectId, cardId) : null;
  if (status !== null) return { projectId, cardId, card: cardStateOf(status), preparing: false };
  const claimedAt = await deps.seedClaimedAt(organizationId);
  if (claimedAt && deps.now() - claimedAt.getTime() < SAMPLE_PREPARING_MS) {
    return { projectId, cardId: null, card: "open", preparing: true };
  }
  return projectId ? { projectId, cardId: null, card: null, preparing: false } : null;
}

sampleSeams.cardState = async (organizationId) => (await readSample(organizationId))?.card ?? null;
sampleSeams.seedAgent = async (input) => {
  await seedSiteCopilotAgent(input, getDb());
};
