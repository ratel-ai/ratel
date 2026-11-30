import type { McpOperation } from "@/lib/mcp/registry";

/**
 * The risk class of an agent tool (ADR-0014). `read` runs in scope. `act` changes state and runs
 * only with consent. `propose` is the class of the card tools (`tools/cards.ts`): they make a card,
 * which may hold an operation call, and change nothing else.
 */
export type RiskClass = "read" | "propose" | "act";

/**
 * What allows one `act` call: an accepted proposal (its card), or a person's explicit command in
 * the thread (that message). There is no auto-act.
 */
export type ConsentToken =
  | { kind: "proposal"; cardId: string; approvedBy: string }
  | { kind: "command"; messageId: string; authorId: string };

/** An operation's class, from `mutates`: one that changes state is `act`. */
export function riskClass(operation: Pick<McpOperation, "mutates">): RiskClass {
  return operation.mutates ? "act" : "read";
}
