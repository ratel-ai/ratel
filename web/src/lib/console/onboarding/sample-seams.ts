/**
 * What the onboarding needs from the project agent's side of the sample project (Site Copilot).
 * The agents sit above the console (ADR-0004), so they fill these when `lib/agents/demo/sample.ts`
 * loads; what reads or seeds the sample imports that module. Unfilled, the sample has no agent rows
 * and the flow has no sample step: nothing fails.
 */

/** The sample project's proposal card: open, decided (accepted, rejected, expired), or none. */
export type SampleCardState = "open" | "decided" | null;

export interface SampleSeams {
  /** The state of the proposal card of the organization's sample project. */
  cardState?: (organizationId: string) => Promise<SampleCardState>;
  /** Writes the project agent's demo rows (cards, a chat, memory) of a seeded sample project. */
  seedAgent?: (input: { projectId: string; organizationId: string }) => Promise<void>;
}

export const sampleSeams: SampleSeams = {};
