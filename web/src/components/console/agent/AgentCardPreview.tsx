"use client";

import { useState } from "react";
import { previewCard } from "@/lib/agents/cards/preview";
import type { CardPreviewProps } from "@/lib/contracts/card-preview";
import { AgentCard } from "./AgentCard";
import { CardLookProvider } from "./CardLook";

/**
 * A card that is not made yet, drawn by the Overview's own card (`AgentCard`) as a member sees it
 * in "Needs you", large. Its buttons do nothing and it has no link, so it
 * makes no network call. An edition loads it through `lib/contracts/card-preview.ts`.
 */
export default function AgentCardPreview({
  card,
  projectId,
  createdAt,
  look = "plain",
}: CardPreviewProps) {
  // A new preview was made now: "just now" stays while the words change.
  const [now] = useState(() => new Date().toISOString());
  return (
    <CardLookProvider look={look}>
      <AgentCard
        projectId={projectId}
        card={previewCard(card, projectId, createdAt ?? now)}
        size="large"
        preview
      />
    </CardLookProvider>
  );
}
