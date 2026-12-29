import type { AgentBudgetReachedInput } from "@/lib/contracts/console-hooks";
import type { MessageDto } from "./dto";
import type { LimitPart } from "./types";

/** An ask that a used budget stopped; `messageId` names the refusal. */
export type RefusedAsk = Pick<AgentBudgetReachedInput, "cap" | "resetsAt" | "ask"> & {
  messageId: string;
};

/**
 * The person's own ask that the thread's last run refused because a budget is used, or null: the
 * run ended in another way, or it worked for someone else (another member, a routine).
 */
export function refusedAsk(
  messages: readonly MessageDto[],
  viewerId: string | null,
): RefusedAsk | null {
  const at = messages.findLastIndex((message) => limitOf(message) !== null);
  const refusal = messages[at];
  const limit = refusal && limitOf(refusal);
  if (!limit || !viewerId) return null;
  // A later ask has its own run.
  if (messages.slice(at + 1).some(isAsk)) return null;
  const asked = messages.slice(0, at).findLast(isAsk);
  if (asked?.author !== "human" || asked.authorId !== viewerId) return null;
  const ask = asked.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
  return { messageId: refusal.id, cap: limit.cap, resetsAt: limit.resetsAt, ask };
}

function isAsk({ author }: MessageDto): boolean {
  return author === "human" || author === "routine" || author === "request";
}

function limitOf(message: MessageDto): LimitPart | null {
  return message.parts.find((part): part is LimitPart => part.type === "limit") ?? null;
}
