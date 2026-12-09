import { cn } from "@ratel/design-system/cn";
import type { CardTopic, CardTopicTone } from "@/lib/views/home/card-topic";

/**
 * A card's topic as the reader sees it (`cardTopic`): the small tag at the top of the card (a dot
 * in the topic's tone and its word), and the tint of the card's surface.
 */

/** The tint of a `surface-lifted` card, by tone; neutral is the surface's own ink. */
export const TOPIC_TINT: Record<CardTopicTone, string> = {
  neutral: "",
  violet: "tint-violet",
  info: "tint-info",
  success: "tint-success",
  accent: "tint-accent",
  warning: "tint-warning",
};

const TAG_TONE: Record<CardTopicTone, { dot: string }> = {
  neutral: { dot: "bg-fg-faint" },
  violet: { dot: "bg-violet" },
  info: { dot: "bg-info" },
  success: { dot: "bg-success" },
  accent: { dot: "bg-accent-mark" },
  warning: { dot: "bg-warning" },
};

export function TopicTag({ topic, className }: { topic: CardTopic; className?: string }) {
  const tone = TAG_TONE[topic.tone];
  // A dot in the topic's tone and its word: the card's tint carries the rest.
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-xs font-medium whitespace-nowrap text-fg-muted",
        className,
      )}
      data-card-topic={topic.id}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", tone.dot)} />
      {topic.label}
    </span>
  );
}
