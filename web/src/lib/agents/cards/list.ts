import type { NeedsYouCard, NeedsYouSetup } from "@/lib/views/home/needs-you";
import {
  type CardStatus,
  type MemberAction,
  memberActions,
  orderCards,
  type UserCardState,
  visibleTo,
} from "./domain";
import type { CardOrigin } from "./origin";
import type { CardStore, UserCardSettings } from "./store";
import type { Card, CardLinkRow } from "./types";

/**
 * One member's list of cards (spec 8.5, 8.6): without what they skipped, acked or deferred, without
 * the cards that others resolved when their setting hides them, in the order of 8.6. The card
 * actions and the Overview's Needs you widget read it.
 */

const LIST_LIMIT = 100;
/** The statuses a list reads; superseded and expired cards leave every list. */
const LISTED: readonly CardStatus[] = ["open", "applying", "resolved", "failed", "acknowledged"];

/** A card as one member sees it: their own state and the actions that apply. */
export type CardView = Omit<Card, "threadId"> & {
  /** Null for a card of Ratel's own (`setup`). */
  threadId: string | null;
  myState: UserCardState | null;
  actions: MemberAction[];
  links: CardLinkRow[];
  origin: CardOrigin | null;
  /** Ratel's own card (`setup.ts`); null for a card of the agent. */
  setup: NeedsYouSetup | null;
};

export async function memberCards(
  store: Pick<CardStore, "listCards" | "userStates" | "listLinks" | "userSettings" | "origins">,
  projectId: string,
  actor: string,
  now: Date,
  /** Reads Ratel's own cards for the member; absent, the list has only the agent's. */
  readSetup?: () => Promise<CardView[]>,
): Promise<{ cards: CardView[]; settings: UserCardSettings }> {
  const [cards, setup] = await Promise.all([
    store.listCards(projectId, { statuses: LISTED, limit: LIST_LIMIT, viewer: actor }),
    readSetup?.(),
  ]);
  const ids = cards.map((card) => card.id);
  const [states, links, settings, origins] = await Promise.all([
    store.userStates(actor, ids),
    store.listLinks(ids),
    store.userSettings(actor),
    store.origins(ids),
  ]);
  const listed = cards.filter((card) => {
    if (!visibleTo(card, states.get(card.id), now)) return false;
    const byOther = card.resolvedBy !== null && card.resolvedBy !== actor && card.status !== "open";
    return settings.showResolvedByOthers || !byOther;
  });
  return {
    cards: withSetup(
      orderCards(listed, links).map((card) =>
        view(card, states.get(card.id), links, origins.get(card.id)),
      ),
      setup ?? [],
    ),
    settings,
  };
}

/**
 * The agent's cards with Ratel's own among them: the setup card in front comes first, but for the
 * open cards of high or critical severity, which do not wait for a setup. An offer that is not in
 * the setup's count comes last, whatever the others are: it is not a finding.
 */
export function withSetup<
  T extends Pick<NeedsYouCard, "status" | "severity"> & { setup: NeedsYouSetup | null },
>(cards: readonly T[], own: readonly T[]): T[] {
  const steps = own.filter(({ setup }) => setup?.progress);
  const offers = own.filter(({ setup }) => !setup?.progress);
  const urgent = (card: T) =>
    card.status === "open" && (card.severity === "high" || card.severity === "critical");
  return steps.length === 0
    ? [...cards, ...offers]
    : [...cards.filter(urgent), ...steps, ...cards.filter((card) => !urgent(card)), ...offers];
}

/** A card with the member's state, its actions, its links and its origin. */
export function view(
  card: Card,
  state: UserCardState | undefined,
  links: readonly CardLinkRow[],
  origin: CardOrigin | undefined,
): CardView {
  return {
    ...card,
    origin: origin ?? null,
    myState: state ?? null,
    actions: memberActions(card),
    links: links.filter((link) => link.fromCardId === card.id || link.toCardId === card.id),
    setup: null,
  };
}
