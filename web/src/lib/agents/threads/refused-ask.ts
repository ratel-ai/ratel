import { budgetUsedLine } from "@/lib/agents/usage/meter";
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
  authorId: string | null,
): RefusedAsk | null {
  const at = messages.findLastIndex((message) => limitOf(message) !== null);
  const refusal = messages[at];
  const limit = refusal && limitOf(refusal);
  if (!limit || !authorId) return null;
  // A later ask has its own run.
  if (messages.slice(at + 1).some(isAsk)) return null;
  const asked = messages.slice(0, at).findLast(isAsk);
  if (asked?.author !== "human" || asked.authorId !== authorId) return null;
  const ask = asked.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
  return { messageId: refusal.id, cap: limit.cap, resetsAt: limit.resetsAt, ask };
}

/** Why the thread's last run ended, for a person: one line when a budget is used, else its words. */
export function failureWords(
  messages: readonly MessageDto[],
  lastError: string | null,
): string | null {
  const last = messages.at(-1);
  return (last && refusalLine(last)) ?? lastError;
}

/** The line of a message that a used budget left, or null for any other message. */
export function refusalLine(message: Pick<MessageDto, "parts">): string | null {
  const limit = limitOf(message);
  return limit && budgetUsedLine(limit);
}

function isAsk({ author }: MessageDto): boolean {
  return author === "human" || author === "routine" || author === "request";
}

function limitOf(message: Pick<MessageDto, "parts">): LimitPart | null {
  return message.parts.find((part): part is LimitPart => part.type === "limit") ?? null;
}
