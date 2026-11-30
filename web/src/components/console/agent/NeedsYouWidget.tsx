"use client";

import { Checkbox } from "@ratel/design-system/checkbox";
import { useState } from "react";
import {
  actOnAgentCardAction,
  changeAgentCardSettingsAction,
  listAgentCardsAction,
} from "@/app/(console)/project/[projectId]/agent/card-actions";
import type { NeedsYou } from "@/lib/views/home/needs-you";
import { type CardActInput, NeedsYouCards } from "./NeedsYouCards";

/**
 * Needs you on the console's Overview: the cards with their buttons. An action answers the card
 * as it is now; the list is then read again, so a card the member skipped, acked or deferred
 * leaves it and the order of spec 8.6 holds.
 */
export function NeedsYouWidget({ projectId, initial }: { projectId: string; initial: NeedsYou }) {
  const [state, setState] = useState(initial);

  async function reload() {
    const listed = await listAgentCardsAction({ projectId });
    if (listed.ok) setState({ cards: listed.cards, settings: listed.settings });
  }

  async function onAct(cardId: string, input: CardActInput) {
    const result = await actOnAgentCardAction({ projectId, cardId, ...input });
    // A card that someone else resolved first shows who did it.
    await reload();
    return result;
  }

  async function onShowResolved(show: boolean) {
    const changed = await changeAgentCardSettingsAction({ projectId, showResolvedByOthers: show });
    if (changed.ok) await reload();
  }

  return (
    <NeedsYouCards
      projectId={projectId}
      cards={state.cards}
      onAct={onAct}
      footer={
        <div className="flex shrink-0 items-center border-t border-line px-3 py-2 text-ui text-fg-muted">
          <Checkbox
            label="Show cards that others resolved"
            checked={state.settings.showResolvedByOthers}
            onCheckedChange={onShowResolved}
          />
        </div>
      }
    />
  );
}
