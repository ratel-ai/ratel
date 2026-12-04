import type { NeedsYouAction, NeedsYouCard } from "./needs-you";

/**
 * What a card shows of its state and which buttons it has. The
 * buttons map to the card actions that exist: Accept = accept, Ok = ack, Not now = defer, Dismiss
 * = reject with feedback on an open proposal and skip otherwise. Reply opens the card's thread
 * and is always there. Only the actions the member has (`card.actions`) give a button, so a
 * read-only surface (no actions) shows none.
 */

export type CardBadgeTone = "decide" | "quiet" | "progress" | "danger";

export type CardFace = {
  /** The badge before the card's one sentence. */
  badge: { label: string; tone: CardBadgeTone };
  /** The one primary button. */
  primary: { label: "Accept" | "Ok"; action: Extract<NeedsYouAction, "accept" | "ack"> } | null;
  dismiss: { action: Extract<NeedsYouAction, "reject" | "skip">; asksFeedback: boolean } | null;
  /** Not now: defer, with the presets. */
  notNow: boolean;
};

export function cardFace(
  card: Pick<NeedsYouCard, "kind" | "status" | "outcome" | "actions" | "resolution">,
): CardFace {
  const has = (action: NeedsYouAction) => card.actions.includes(action);
  return {
    badge: badgeOf(card),
    primary: has("accept")
      ? { label: "Accept", action: "accept" }
      : has("ack")
        ? { label: "Ok", action: "ack" }
        : null,
    dismiss: has("reject")
      ? { action: "reject", asksFeedback: true }
      : has("skip")
        ? { action: "skip", asksFeedback: false }
        : null,
    notNow: has("defer"),
  };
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
