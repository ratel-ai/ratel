"use client";

import { SplitCard, SplitCardText, SplitCardTitle } from "@ratel/design-system/split-card";
import { useId, useState } from "react";
import { previewCard } from "@/lib/agents/cards/preview";
import type { CardPreviewProps } from "@/lib/contracts/card-preview";
import { cardPaper } from "@/lib/views/home/card-paper";
import { AgentCard, type CardParts, CardTopicLine } from "./AgentCard";
import { AgentCardDetails, hasMore } from "./AgentCardDetails";

/**
 * A card that is not made yet, drawn from the parts of the Overview's own card (`AgentCard`) on one
 * sheet, with its evidence beside it (`SplitCard`). Its buttons do nothing and it has no link, so it
 * makes no network call. An edition loads it through `lib/contracts/card-preview.ts`.
 */
export default function AgentCardPreview({ card, projectId, createdAt }: CardPreviewProps) {
  // A new preview was made now: "just now" stays while the words change.
  const [now] = useState(() => new Date().toISOString());
  return (
    <AgentCard
      projectId={projectId}
      card={previewCard(card, projectId, createdAt ?? now)}
      frame={(parts) => <PreviewSheet projectId={projectId} parts={parts} />}
      preview
    />
  );
}

function PreviewSheet({ projectId, parts }: { projectId: string; parts: CardParts }) {
  const { card, title, summary, evidence, cut } = parts;
  // Everything the card holds, under the title of a card with no evidence.
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  const opened = details && !evidence;
  return (
    <SplitCard
      {...parts.article}
      actions={parts.actions}
      paper={cardPaper(card)}
      head={
        <header className="flex min-h-7 min-w-0 items-center gap-3">
          <CardTopicLine card={card} />
          <div className="ml-auto flex shrink-0 items-center gap-3">
            {parts.severity}
            {parts.state}
            {parts.age}
            {parts.menu}
          </div>
        </header>
      }
      evidence={evidence}
    >
      <SplitCardTitle ref={title.ref} id={title.id} title={card.title}>
        <span data-card-words>{card.title}</span>
      </SplitCardTitle>
      {/* It stays on the page while the details show, and `cut` keeps its last measure. */}
      <SplitCardText ref={summary.ref} id={summary.id} className="mt-2.5" hidden={opened}>
        <span data-card-words>{card.summary}</span>
      </SplitCardText>
      {opened ? (
        <div className="mt-2.5">
          <AgentCardDetails
            id={detailsId}
            projectId={projectId}
            card={card}
            preview
            title={cut.title}
          />
        </div>
      ) : null}
      {!evidence && (cut.summary || cut.title || details || hasMore(card, null)) ? (
        <button
          type="button"
          onClick={() => setDetails((current) => !current)}
          aria-expanded={details}
          aria-label={`${details ? "Show less" : "Show more"} of ${card.title}`}
          className="mt-2 w-fit rounded-sm text-ui font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
          data-card-toggle
        >
          {details ? "Show less" : "Show more"}
        </button>
      ) : null}
      {parts.outcome}
    </SplitCard>
  );
}
