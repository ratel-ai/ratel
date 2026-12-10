import type { CardStore } from "@/lib/agents/cards/store";
import type { OverviewAsk } from "@/lib/agents/threads/store";
import { type InViewCard, MAX_OVERVIEW_CARDS, overviewPrompt } from "./prompt";

/**
 * What an Overview ask adds to its run (`job.ts`): the prompt with the cards in view, the cards it
 * may replace with who sees each, and its cap of cards. A card no longer open, or private to
 * another member, is left out, so the run never sees or replaces it.
 */
export type OverviewRun = {
  prompt: string;
  replaceable: ReadonlyMap<string, string | null>;
  maxCards: number;
  /** The run may change the member's own layout (`layout.ts`): an ask may, an edit of a card not. */
  layout: boolean;
};

export async function overviewRunOf(
  ask: OverviewAsk | undefined,
  thread: { projectId: string; privateTo: string | null },
  store: Pick<CardStore, "getCard">,
): Promise<OverviewRun | null> {
  if (!ask) return null;
  const read = await Promise.all(ask.cards.map((id) => store.getCard(thread.projectId, id)));
  const inView = read.filter(
    (card): card is NonNullable<typeof card> =>
      card !== null &&
      card.status === "open" &&
      (card.privateTo === null || card.privateTo === thread.privateTo),
  );
  // An edit stays an edit when its card closed meanwhile: it replaces nothing then.
  const edit = Boolean(ask.replace);
  const replace =
    ask.replace && inView.some((card) => card.id === ask.replace) ? ask.replace : null;
  const replaceable = new Map(
    inView
      .filter((card) => !edit || card.id === replace)
      .map((card) => [card.id, card.privateTo] as const),
  );
  const cards: InViewCard[] = inView.map((card) => ({
    id: card.id,
    kind: card.kind,
    title: card.title,
    summary: card.summary,
    why: card.why,
    action: card.action,
  }));
  return {
    prompt: overviewPrompt({ cards, ...(ask.replace ? { replace: ask.replace } : {}) }),
    replaceable,
    maxCards: edit ? 1 : MAX_OVERVIEW_CARDS,
    layout: !edit,
  };
}
