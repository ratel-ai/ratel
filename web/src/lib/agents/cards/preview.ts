import { agentHref } from "@/lib/agents/paths";
import type { CardPreviewInput } from "@/lib/contracts/card-preview";
import type { NeedsYouCard, NeedsYouVisual } from "@/lib/views/home/needs-you";
import { memberActions } from "./domain";

/**
 * A card that is not made yet, as a member would get it in "Needs you" (`NeedsYouCard`): open,
 * with the actions of its kind, no origin (a card that the agent found by itself says only when),
 * no resolution and nothing applied. `components/console/agent/AgentCardPreview.tsx` draws it.
 */

/** The id of every preview: no card has it. */
export const PREVIEW_CARD_ID = "00000000-0000-4000-8000-000000000000";

export function previewCard(
  input: CardPreviewInput,
  projectId: string,
  createdAt: string,
): NeedsYouCard {
  const action = input.kind === "proposal" ? (input.action ?? null) : null;
  return {
    id: PREVIEW_CARD_ID,
    kind: input.kind,
    status: "open",
    outcome: null,
    severity: input.severity,
    title: input.title,
    summary: input.summary,
    why: input.why?.trim() ? input.why : null,
    evidence: input.evidence.map((item) =>
      item.value ? { label: item.label, value: item.value } : { label: item.label },
    ),
    visual: drawable(input.visual),
    action,
    threadId: PREVIEW_CARD_ID,
    threadHref: agentHref(projectId, PREVIEW_CARD_ID),
    findings: 1,
    resolution: null,
    feedback: null,
    failure: null,
    myState: null,
    actions: memberActions({ kind: input.kind, status: "open" }),
    links: [],
    origin: null,
    createdAt,
    updatedAt: createdAt,
    seen: "",
    effects: [],
    fix: null,
    published: null,
    setup: null,
  };
}

/** The visual items that the card draws; null when none is left. */
function drawable(visual: unknown): NeedsYouVisual[] | null {
  if (!Array.isArray(visual)) return null;
  const items = visual.filter(isVisual);
  return items.length > 0 ? items : null;
}

function isVisual(item: unknown): item is NeedsYouVisual {
  if (!item || typeof item !== "object") return false;
  const value = item as Record<string, unknown>;
  switch (value.type) {
    case "traces":
      return (
        Array.isArray(value.traceIds) &&
        value.traceIds.length > 0 &&
        value.traceIds.every((id) => typeof id === "string" && id.length > 0)
      );
    case "eval":
      return typeof value.evalId === "string" && value.evalId.length > 0;
    case "fix":
      return typeof value.fixId === "string" && value.fixId.length > 0;
    case "widget":
      return Boolean(value.definition) && typeof value.definition === "object";
    default:
      return false;
  }
}
