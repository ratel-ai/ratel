import { cn } from "@ratel/design-system/cn";
import {
  Activity,
  Bell,
  GitCommitHorizontal,
  type LucideIcon,
  MessageSquare,
  Scale,
  SlidersHorizontal,
} from "lucide-react";
import type { CardTopic, CardTopicIcon, CardTopicTone } from "@/lib/views/home/card-topic";

/**
 * A card's topic as the reader sees it (`cardTopic`): the small tag at the top of the card, and
 * the tint of the card's surface. The tag's label is in the text color, so it reads on every tint;
 * the icon and the tag's ground carry the tone.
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

const TAG_TONE: Record<CardTopicTone, { ground: string; icon: string }> = {
  neutral: { ground: "bg-fg/8", icon: "text-fg-muted" },
  violet: { ground: "bg-violet/15", icon: "text-violet" },
  info: { ground: "bg-info-subtle", icon: "text-info" },
  success: { ground: "bg-success-subtle", icon: "text-success" },
  accent: { ground: "bg-accent-subtle", icon: "text-accent-glyph" },
  warning: { ground: "bg-warning-subtle", icon: "text-warning" },
};

const ICON: Record<CardTopicIcon, LucideIcon> = {
  bell: Bell,
  sliders: SlidersHorizontal,
  activity: Activity,
  git: GitCommitHorizontal,
  message: MessageSquare,
  scale: Scale,
};

export function TopicTag({ topic, className }: { topic: CardTopic; className?: string }) {
  const Icon = ICON[topic.icon];
  const tone = TAG_TONE[topic.tone];
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 rounded-full pr-2 pl-1.5 text-xs font-medium whitespace-nowrap text-fg",
        tone.ground,
        className,
      )}
      data-card-topic={topic.id}
    >
      <Icon aria-hidden className={cn("size-3", tone.icon)} />
      {topic.label}
    </span>
  );
}
