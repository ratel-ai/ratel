/**
 * The cards of a project's agent ("Needs you"), lent to an edition whose own pages post them. A
 * posted card is the Project Agent's own: it opens in a new thread of the agent, with one message
 * of the agent and no member's message and no routine run, so the card's origin line says only
 * when. The project's daily cap and minimum severity do not hold it back. A proposal holds one
 * operation of the Project Agent's toolset, which runs when a member accepts the card, as for any
 * card.
 *
 * The caller answers for who is asking: the core records no author on the card or its thread.
 */

export type AgentCardKind = "proposal" | "notification";

export type AgentCardSeverity = "info" | "low" | "medium" | "high" | "critical";

export type AgentCardStatus =
  | "open"
  | "applying"
  | "resolved"
  | "failed"
  | "acknowledged"
  | "superseded"
  | "expired";

export type AgentCardInput = {
  projectId: string;
  kind: AgentCardKind;
  severity: AgentCardSeverity;
  title: string;
  summary: string;
  why?: string;
  evidence: readonly { label: string; value?: string }[];
  /** What the console shows on the card (a widget definition, trace ids, an eval). The core checks it. */
  visual?: unknown;
  /** The call that a proposal runs on accept. A proposal needs it; a notification has none. */
  action?: { operationId: string; params: Record<string, unknown> };
  /** A card that is still open with the same key is updated, not repeated. */
  dedupeKey?: string;
};

export type AgentCardSummary = {
  id: string;
  projectId: string;
  kind: AgentCardKind;
  status: AgentCardStatus;
  outcome: "accepted" | "rejected" | null;
  severity: AgentCardSeverity;
  title: string;
  summary: string;
  why: string | null;
  evidence: { label: string; value?: string }[];
  /** As the card stores it (a widget definition, trace ids, an eval). */
  visual: unknown;
  action: { operationId: string; params: Record<string, unknown> } | null;
  dedupeKey: string | null;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt: Date | null;
};

export type PostAgentCardResult =
  | { ok: true; outcome: "created" | "updated"; card: AgentCardSummary }
  | {
      ok: false;
      error:
        | "not_found"
        | "invalid"
        | "unknown_operation"
        | "not_an_action"
        | "invalid_params"
        | "applying";
      message: string;
      issues?: string[];
    };

export type ExpireAgentCardResult =
  | { ok: true; card: AgentCardSummary }
  | { ok: false; error: "not_found" | "not_open"; message: string };

export type AgentCardsPort = {
  /** Make a card of the project's agent. */
  post(input: AgentCardInput): Promise<PostAgentCardResult>;
  /** The project's shared cards, the last changed first. A member's private cards are left out. */
  list(projectId: string, options: { limit: number }): Promise<AgentCardSummary[]>;
  /** Close an open card: no member sees it any more. */
  expire(projectId: string, cardId: string): Promise<ExpireAgentCardResult>;
};
