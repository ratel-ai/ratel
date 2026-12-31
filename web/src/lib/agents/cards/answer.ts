import type { AgentThread, LimitPart } from "@/lib/agents/threads/types";
import { budgetUsedLine } from "@/lib/agents/usage/meter";
import type { CardStore, FindingInput } from "./store";

/**
 * A member's background ask ends with one card for them (plan decision private-cards). The run is
 * told so (`ANSWER_AS_CARD_PROMPT`); the card tools count what it makes (`countingCardStore`); a
 * run that ends without a card gets its last answer, or why it stopped, wrapped in a private
 * notification (`ensureAnswerCard`), so the member always gets a card.
 */

export const ANSWER_AS_CARD_PROMPT = `
## A background ask

One member asked this in the background, in a thread that only they see. End the work with exactly one card for them: notify_team with the answer (put the answer in the summary, the facts in the evidence), or propose_action when the answer is a change to make. The card is private to that member.`;

/** The longest answer a wrapped card holds. */
const MAX_SUMMARY = 2_000;
/** The fallback card is always made: no cap and no minimum severity holds it back. */
const ALWAYS = { dailyCap: Number.MAX_SAFE_INTEGER, minSeverity: "info" as const };

/** The card store, counting the cards that the run made or updated. */
export function countingCardStore<S extends Pick<CardStore, "recordFinding">>(
  store: S,
): { store: S; made(): number } {
  let made = 0;
  return {
    store: {
      ...store,
      async recordFinding(input, limits) {
        const result = await store.recordFinding(input, limits);
        if (result.outcome === "created" || result.outcome === "updated") made += 1;
        return result;
      },
    },
    made: () => made,
  };
}

export type AskOutcome = {
  status: "idle" | "failed" | "stopped";
  answer: string | null;
  error?: string;
  /** The budget that is used, when that stopped the run. */
  limit?: Omit<LimitPart, "type">;
};

/** When the run made no card, wrap its last answer (or why it stopped) in a private card. */
export async function ensureAnswerCard(
  thread: AgentThread,
  outcome: AskOutcome,
  deps: { store: Pick<CardStore, "recordFinding">; made: number; now: Date },
): Promise<void> {
  if (deps.made > 0) return;
  await deps.store.recordFinding(answerFinding(thread, outcome), {
    ...ALWAYS,
    dayStart: deps.now,
  });
}

/** The notification that holds the run's answer, for the thread's member. */
export function answerFinding(thread: AgentThread, outcome: AskOutcome): FindingInput {
  const answer = outcome.answer?.trim();
  const summary = answer
    ? clip(answer)
    : outcome.status === "idle"
      ? "The agent finished without an answer. Reply to ask again."
      : outcome.limit
        ? budgetUsedLine(outcome.limit)
        : `The agent could not answer: ${outcome.error ?? "the run stopped."} Reply to try again.`;
  return {
    projectId: thread.projectId,
    organizationId: thread.organizationId,
    threadId: thread.id,
    runJobId: thread.runJobId,
    kind: "notification",
    severity: "low",
    title: thread.title,
    summary,
    evidence: [],
    privateTo: thread.privateTo ?? thread.createdBy,
  };
}

function clip(text: string): string {
  return text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY - 1).trimEnd()}…` : text;
}
