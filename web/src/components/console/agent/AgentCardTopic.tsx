import { cn } from "@ratel/design-system/cn";
import { type Paper, paperEdge } from "@ratel/design-system/paper";
import type { CardTopic, CardTopicTone } from "@/lib/views/home/card-topic";

/**
 * A card's topic as the reader sees it (`cardTopic`): the small tag at the top of the card (a dot
 * in the color of its paper, or in the topic's tone, and its word).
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

/** The dot of a tag in the `plain` look, by tone. */
const TONE_DOT: Record<CardTopicTone, string> = {
  neutral: "bg-fg-faint",
  violet: "bg-violet",
  info: "bg-info",
  success: "bg-success",
  accent: "bg-accent-mark",
  warning: "bg-warning",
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
  /** Absent in the `plain` look: the dot then has the topic's tone. */
  paper?: Paper;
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
      {paper ? (
        <PaperDot paper={paper} />
      ) : (
        <span aria-hidden className={cn("size-1.5 rounded-full", TONE_DOT[topic.tone])} />
      )}
      {topic.label}
    </span>
  );
}
