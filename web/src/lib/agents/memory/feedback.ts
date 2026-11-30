import type { AuditStore, AuditSurface } from "@/lib/agents/audit/store";
import { type CardSignal, cardFeedbackItem } from "./domain";
import type { MemoryStore } from "./store";
import type { MemoryItem } from "./types";

/**
 * The feedback loop (spec 7, D23): a member's answer to a card becomes memory. A reject keeps a
 * project item (strong with feedback), an accept a positive one that replaces an older reject of
 * the same finding, and a skip a weak item of the member's own. A project item is audited as the
 * member's change, with the card.
 */

export type LearnDeps = {
  store: Pick<MemoryStore, "recordFeedback">;
  audit: Pick<AuditStore, "record">;
  surface: AuditSurface;
};

/** Keep what a member's answer to a card teaches. */
export async function learnFromCard(signal: CardSignal, deps: LearnDeps): Promise<MemoryItem> {
  const { item, replaced } = await deps.store.recordFeedback(cardFeedbackItem(signal), signal.now);
  if (item.scope === "project") {
    await deps.audit.record({
      projectId: item.projectId,
      organizationId: item.organizationId,
      agent: "project",
      approverId: signal.actor.id,
      approverName: signal.actor.name,
      surface: deps.surface,
      consent: "member",
      cardId: signal.card.id,
      operationId: "save_agent_memory",
      params: { source: "card", signal: signal.signal, findingKey: item.findingKey },
      before: replaced.length > 0 ? replaced : null,
      after: item,
      outcome: "ok",
    });
  }
  return item;
}
