import { agentHref } from "@/lib/agents/paths";
import type { CardView } from "./actions";

/**
 * A card as the browser and an MCP client get it: dates as ISO strings, the resolution as who,
 * how, where and when, the member's own state, the actions that apply, and the link to its thread.
 */
export type CardDto = {
  id: string;
  kind: CardView["kind"];
  status: CardView["status"];
  outcome: CardView["outcome"];
  severity: CardView["severity"];
  title: string;
  summary: string;
  why: string | null;
  evidence: CardView["evidence"];
  visual: CardView["visual"];
  action: CardView["action"];
  threadId: string;
  threadHref: string;
  findings: number;
  resolution: {
    by: string;
    name: string | null;
    via: NonNullable<CardView["resolvedVia"]>;
    at: string;
  } | null;
  feedback: string | null;
  failure: string | null;
  myState: { status: string; deferredUntil: string | null } | null;
  actions: CardView["actions"];
  links: CardView["links"];
  createdAt: string;
  updatedAt: string;
};

export function cardDto(card: CardView): CardDto {
  return {
    id: card.id,
    kind: card.kind,
    status: card.status,
    outcome: card.outcome,
    severity: card.severity,
    title: card.title,
    summary: card.summary,
    why: card.why,
    evidence: card.evidence,
    visual: card.visual,
    action: card.action,
    threadId: card.threadId,
    threadHref: agentHref(card.projectId, card.threadId),
    findings: card.findings,
    resolution:
      card.resolvedBy && card.resolvedVia && card.resolvedAt
        ? {
            by: card.resolvedBy,
            name: card.resolvedByName,
            via: card.resolvedVia,
            at: card.resolvedAt.toISOString(),
          }
        : null,
    feedback: card.feedback,
    failure: card.failure,
    myState: card.myState
      ? {
          status: card.myState.status,
          deferredUntil: card.myState.deferredUntil?.toISOString() ?? null,
        }
      : null,
    actions: card.actions,
    links: card.links,
    createdAt: card.createdAt.toISOString(),
    updatedAt: card.updatedAt.toISOString(),
  };
}
