import { isFixHandoff, isFixPublish } from "@/lib/views/fix-requests/handoff";
import type { NeedsYouAction, NeedsYouCard } from "./needs-you";

/**
 * What a card shows of its state and which buttons it has. The
 * buttons map to the card actions that exist: Accept = accept, Ok = ack, Not now = defer, Dismiss
 * = reject on an open proposal and skip otherwise, at once and with no reason asked. Reply writes
 * in the card's thread, in place, and is always there. Only the actions the member has (`card.actions`) give a button, so a
 * read-only surface (no actions) shows none.
 *
 * A card that asks a person to hand a fix to their coding agent (`isFixHandoff`) asks no approval:
 * it has no Accept (the hand-off copies the fix's prompt, on the card's fix face or on the fix's
 * panel), and its Dismiss is the member's own skip, so it never touches the fix's request. Once
 * done, it says "Handed off", never "Applying" or "Accepted": Ratel applies nothing.
 *
 * A card whose accept approves and publishes a tested Catalog prompt edit (`isFixPublish`) says so:
 * its primary button is "Approve & publish", and once done it names the version it made live.
 */

export type CardBadgeTone = "decide" | "quiet" | "progress" | "danger";

export type CardFace = {
  /**
   * A fix's hand-off (`isFixHandoff`) that this member can do from the card: its copy is the
   * primary button, and the copy accepts the card (`decide_fix_request` with `handed_off`).
   */
  handoff: { label: string; text: string } | null;
  /** The badge before the card's one sentence. */
  badge: { label: string; tone: CardBadgeTone };
  /** The one primary button. */
  primary: {
    label: "Accept" | "Approve & publish" | "Ok";
    action: Extract<NeedsYouAction, "accept" | "ack">;
  } | null;
  dismiss: { action: Extract<NeedsYouAction, "reject" | "skip"> } | null;
  /** Not now: defer, with the presets. */
  notNow: boolean;
};

export function cardFace(
  card: Pick<
    NeedsYouCard,
    "kind" | "status" | "outcome" | "actions" | "resolution" | "action" | "fix" | "published"
  >,
): CardFace {
  const has = (action: NeedsYouAction) => card.actions.includes(action);
  if (isFixHandoff(card.action) && card.status === "open") {
    return {
      handoff: has("accept") ? (card.fix?.handoff ?? null) : null,
      badge: { label: "Hand it to your coding agent.", tone: "decide" },
      primary: null,
      dismiss: has("skip") ? { action: "skip" } : null,
      notNow: has("defer"),
    };
  }
  return {
    handoff: null,
    badge: isHandedOff(card)
      ? handedOffBadge(card)
      : card.published && card.status === "resolved"
        ? { label: `Published as v${card.published.version}.`, tone: "quiet" }
        : badgeOf(card),
    primary: has("accept")
      ? { label: isFixPublish(card.action) ? "Approve & publish" : "Accept", action: "accept" }
      : has("ack")
        ? { label: "Ok", action: "ack" }
        : null,
    dismiss: has("reject") ? { action: "reject" } : has("skip") ? { action: "skip" } : null,
    notNow: has("defer"),
  };
}

/** How the card was resolved, before "by <name>": "Handed off" for a fix's hand-off. */
export function resolutionWord(
  card: Pick<NeedsYouCard, "status" | "outcome" | "action"> &
    Partial<Pick<NeedsYouCard, "published">>,
): string {
  if (card.status === "acknowledged") return "Acked";
  if (card.status === "failed") {
    if (isFixPublish(card.action)) return "Tried to approve & publish, but it failed,";
    return isFixHandoff(card.action)
      ? "Tried to hand off, but it failed,"
      : "Accepted, but it failed,";
  }
  if (card.outcome === "rejected") return "Rejected";
  if (card.published) return `Approved & published as v${card.published.version}`;
  return isHandedOff(card) ? "Handed off" : "Accepted";
}

/** A fix's hand-off that a person did (the card's accept), still being recorded or recorded. */
function isHandedOff(card: Pick<NeedsYouCard, "status" | "outcome" | "action">): boolean {
  return (
    isFixHandoff(card.action) &&
    card.outcome === "accepted" &&
    (card.status === "applying" || card.status === "resolved")
  );
}

function handedOffBadge(card: Pick<NeedsYouCard, "status">): CardFace["badge"] {
  return card.status === "applying"
    ? { label: "Handing off.", tone: "progress" }
    : { label: "Handed off.", tone: "quiet" };
}

function badgeOf(card: Pick<NeedsYouCard, "kind" | "status">): CardFace["badge"] {
  switch (card.status) {
    case "applying":
      return { label: "Applying.", tone: "progress" };
    case "failed":
      return { label: "It failed.", tone: "danger" };
    case "open":
      return card.kind === "proposal"
        ? { label: "Needs your decision.", tone: "decide" }
        : { label: "Nothing to decide.", tone: "quiet" };
    default:
      return card.kind === "proposal"
        ? { label: "Already decided.", tone: "quiet" }
        : { label: "Nothing to decide.", tone: "quiet" };
  }
}

/**
 * An operation id (`set_catalog_override`) as a short sentence for a person ("Set catalog
 * override"). The id itself stays in the diff, for whoever wants it.
 */
export function operationLabel(operationId: string): string {
  const words = operationId.split("_").filter(Boolean).join(" ");
  return words ? `${words[0]?.toUpperCase()}${words.slice(1)}` : "";
}

/** A call that waits for a person's decision, in plain words. */
export type CallText = {
  /** What the call does, as a short sentence with no full stop. */
  label: string;
  /** What changes after it; null when the operation has no words of its own. */
  effect: string | null;
};

export function callText(call: { operationId: string; params: Record<string, unknown> }): CallText {
  if (isFixPublish(call)) {
    return {
      label: "Approve & publish the prompt edit",
      effect:
        "Its tested candidate becomes the next live version of the prompt, and the release is recorded. Restore brings the old version back.",
    };
  }
  if (call.operationId === "decide_fix_request" && call.params.outcome === "handed_off") {
    return {
      label: "Hand the fix to your coding agent",
      effect:
        "It records who handed the fix off and when. The fix is Handed off until it is marked shipped.",
    };
  }
  return (
    (call.operationId === "change_attribute_mapping" ? mappingText(call.params) : null) ?? {
      label: operationLabel(call.operationId),
      effect: null,
    }
  );
}

/** `change_attribute_mapping` (ADR-0026); null for params that it would refuse. */
function mappingText(params: Record<string, unknown>): CallText | null {
  return params.concept === "session"
    ? sessionMappingText(params)
    : params.concept === "decision"
      ? decisionMappingText(params)
      : null;
}

function decisionMappingText({
  action,
  name: removed,
  decision,
}: Record<string, unknown>): CallText | null {
  const applies = "It applies at once, to the stored traces too. No trace changes.";
  if (action === "remove") {
    if (typeof removed !== "string" || !removed.trim()) return null;
    return {
      label: `Stop showing the decision ${removed.trim()}`,
      effect: `The session replay no longer shows ${removed.trim()} as a step. ${applies}`,
    };
  }
  if (action !== "set" || typeof decision !== "object" || decision === null) return null;
  const { name, after_tool: tool, ...fields } = decision as Record<string, unknown>;
  const keys = Object.values(fields).filter((key) => typeof key === "string");
  if (typeof name !== "string" || !name.trim() || keys.length === 0) return null;
  const place = typeof tool === "string" && tool.trim() ? `, after the call to ${tool.trim()}` : "";
  return {
    label: `Show the decision ${name.trim()} in the session replay`,
    effect: `The session replay shows ${name.trim()} as a step${place}. It reads ${keys.join(", ")}. This choice replaces an earlier one with the same name. ${applies}`,
  };
}

function sessionMappingText({ action, keys }: Record<string, unknown>): CallText | null {
  const applies = "It can take 1 minute to apply. The stored traces do not change.";
  if (action === "remove") {
    return {
      label: "Remove the custom session id",
      effect: `New traces get their session from the standard attributes, such as gen_ai.conversation.id. ${applies}`,
    };
  }
  if (action !== "set" || !Array.isArray(keys) || keys.length === 0) return null;
  if (!keys.every((key) => typeof key === "string")) return null;
  const named = keys.join(", then ");
  return {
    label: `Use ${named} as the session id`,
    effect: `New traces get their session from ${named}. A trace without it keeps its standard session id. This choice replaces each earlier custom attribute. ${applies}`,
  };
}
