"use client";

import { Checkbox } from "@ratel/design-system/checkbox";
import { type ReactNode, useState } from "react";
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
export function NeedsYouWidget({
  projectId,
  initial,
  upsell,
}: {
  projectId: string;
  initial: NeedsYou;
  /** The edition's upsell beside a Free cap's warning or stop; absent in the open-source edition. */
  upsell?: ReactNode;
}) {
  const [state, setState] = useState(initial);

  async function reload() {
    const listed = await listAgentCardsAction({ projectId });
    if (listed.ok) setState((now) => ({ ...now, cards: listed.cards, settings: listed.settings }));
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
      notice={
        <AgentLimitNotice limit={state.limit} upsell={upsell} cards={state.cards.length > 0} />
      }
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

/**
 * The Free limit's state above the cards (spec 9.1, 12.2): the agent stopped (no runs, no chat, no
 * new cards; the cards stay actionable), or it is near a cap. Nothing when the agent is free to work.
 */
function AgentLimitNotice({
  limit,
  upsell,
  cards,
}: {
  limit: NeedsYou["limit"];
  upsell?: ReactNode;
  /** Whether cards follow: they stay actionable while the agent is stopped. */
  cards: boolean;
}) {
  if (limit.allowed && !limit.warning) return null;
  const resetsAt = limit.allowed ? limit.warning?.resetsAt : limit.resetsAt;
  const resets = resetsAt ? ` It resets ${new Date(resetsAt).toLocaleString()}.` : "";
  const text = limit.allowed
    ? `The agent used ${Math.round((limit.warning?.usedShare ?? 0) * 100)}% of its free weekly budget.${resets}`
    : `The agent stopped: ${limit.message}${resets}${cards ? " The cards below stay actionable." : ""}`;
  return (
    <div
      role="status"
      data-agent-limit={limit.allowed ? "warning" : "stopped"}
      className="shrink-0 space-y-1 border-b border-line px-3 py-2 text-ui"
    >
      <p className={limit.allowed ? "text-fg-muted" : "text-warning"}>{text}</p>
      {upsell}
    </div>
  );
}
