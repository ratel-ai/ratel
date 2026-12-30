import { cn } from "@ratel/design-system/cn";
import { type Paper, paperEdge } from "@ratel/design-system/paper";
import type { CardTopic, CardTopicTone } from "@/lib/views/home/card-topic";

/**
 * A card's topic as the reader sees it (`cardTopic`): the small tag at the top of the card (a dot
 * in the color of its paper, and its word).
 */

/**
 * The tint of a `surface-lifted` card, by tone: none. Every card has the surface's own ink, and
 * its topic is said by the tag; a tone mixed into the dark surface read as brown.
 */
export const TOPIC_TINT: Record<CardTopicTone, string> = {
  neutral: "",
  violet: "",
  info: "",
  success: "",
  accent: "",
  warning: "",
};

/** A dot in the color of a card's paper; the ring keeps a dark one visible on a dark surface. */
export function PaperDot({ paper }: { paper: Paper }) {
  return (
    <span
      aria-hidden
      className="size-2 shrink-0 rounded-full ring-1 ring-fg/30"
      style={{ backgroundColor: paperEdge(paper) }}
    />
  );
}

export function TopicTag({
  topic,
  paper,
  className,
}: {
  topic: CardTopic;
  paper: Paper;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-xs font-medium whitespace-nowrap text-fg-muted",
        className,
      )}
      data-card-topic={topic.id}
    >
      <PaperDot paper={paper} />
      {topic.label}
    </span>
  );
}
