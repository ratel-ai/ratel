"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Input } from "@ratel/design-system/input";
import { Bot, ChevronDown, Clock, MessageSquare, Repeat, Reply, X } from "lucide-react";
import Link from "next/link";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { CopyChangeButton } from "@/components/console/fixes/CopyChangeButton";
import { cardPrompt, cardShortId } from "@/lib/agents/cards/prompt";
import { type CardBadgeTone, cardFace } from "@/lib/views/home/card-buttons";
import { cardTopic } from "@/lib/views/home/card-topic";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { AgentCardDetails, hasCardDetails } from "./AgentCardDetails";
import { TOPIC_TINT, TopicTag } from "./AgentCardTopic";

/**
 * One card of the agent: a proposal or a notification. It reads as a card by depth and color, with
 * no border (`surface-lifted`): its surface has the tint of its topic (`cardTopic`), and the tag at
 * its top names the topic. Collapsed it shows the tag, where it comes from, its short id, its
 * title, its summary on three lines at most and its actions. `Copy prompt` puts the card's one
 * line for Claude Code on the clipboard (`cardPrompt`, the same line as on the Slack message). `Show more…` opens the rest in place: the full summary,
 * the why, the evidence, the visuals and a proposal's change. The actions are Dismiss (at once, no
 * reason asked), Not now, Reply and one primary button (`cardFace`), which is what says that a
 * card needs a decision, with one quiet word beside the tag. Reply links the agent's text box of
 * the page to the card (`onReply`); the linked card stands higher. Two sizes: `large` on the
 * Overview, `compact` in the floating agent.
 */

export type StackSize = "large" | "compact";

export type DeferChoice = {
  preset: "1h" | "tomorrow_9" | "next_monday_9" | "custom";
  until?: string;
};

export type CardActInput =
  | { action: "accept" | "ack" | "skip" | "reject" }
  | { action: "defer"; defer: DeferChoice & { timeZone?: string } };

export type CardActResult = { ok: true; card: NeedsYouCard } | { ok: false; error: string };

/** What Dismiss sends for a card: reject for an open proposal, skip otherwise. */
export type CardDismissAction = "reject" | "skip";

/** The dot of the quiet state word beside the tag. */
const STATE_DOT: Record<CardBadgeTone, string> = {
  decide: "bg-warning",
  quiet: "bg-fg-faint",
  progress: "bg-info",
  danger: "bg-danger",
};

const SURFACE: Record<"ui" | "slack" | "mcp", string> = {
  ui: "in the console",
  slack: "in Slack",
  mcp: "through MCP",
};

/** The presets of Not now; a plain click uses the first. */
const DEFER_PRESETS: Array<{ preset: Exclude<DeferChoice["preset"], "custom">; label: string }> = [
  { preset: "1h", label: "1 hour" },
  { preset: "tomorrow_9", label: "Tomorrow 09:00" },
  { preset: "next_monday_9", label: "Next Monday 09:00" },
];

const TRIGGER_LABEL = { schedule: "on its schedule", manual: "run by hand", event: "on an event" };

export function AgentCard({
  projectId,
  card,
  size,
  onAct,
  onDismiss,
  onReply,
  linked = false,
  dismissError,
}: {
  projectId: string;
  card: NeedsYouCard;
  size: StackSize;
  /** Absent: the card is read-only. */
  onAct?: (cardId: string, input: CardActInput) => Promise<CardActResult>;
  /** Dismiss with Undo: the card leaves at once. Absent, Dismiss acts through `onAct`. */
  onDismiss?: (card: NeedsYouCard, action: CardDismissAction) => void;
  /** Link the page's agent text box to this card. Absent: a link to the card's thread. */
  onReply?: (card: NeedsYouCard) => void;
  /** The agent's text box answers this card now. */
  linked?: boolean;
  /** Why the card is back: its dismiss did not go through. */
  dismissError?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [deferOpen, setDeferOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [actError, setActError] = useState<string | null>(null);
  const summaryId = useId();
  const detailsId = useId();
  const summary = useRef<HTMLParagraphElement>(null);
  const clamped = useClamped(summary, expanded, card.summary);
  const face = cardFace(onAct ? card : { ...card, actions: [] });
  const topic = cardTopic(card);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const details = hasCardDetails(card);
  const error = actError ?? dismissError ?? null;
  const large = size === "large";

  async function act(input: CardActInput) {
    if (!onAct) return;
    setBusy(true);
    setActError(null);
    try {
      const result = await onAct(card.id, input);
      if (!result.ok) setActError(result.error);
      else setDeferOpen(false);
    } catch {
      setActError("Could not do that. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const defer = (preset: DeferChoice["preset"], until?: string) =>
    act({ action: "defer", defer: { preset, ...(until ? { until } : {}), timeZone } });

  function dismiss(action: CardDismissAction) {
    if (onDismiss) onDismiss(card, action);
    else void act({ action });
  }

  return (
    <article
      className={cn(
        "surface-lifted flex flex-col outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        TOPIC_TINT[topic.tone],
        large ? "gap-2.5 px-5 py-4" : "max-h-[min(70vh,34rem)] gap-2 overflow-y-auto p-3.5",
      )}
      // Takes the focus when the card before it leaves the stack.
      tabIndex={-1}
      aria-labelledby={`${summaryId}-title`}
      data-card={card.id}
      data-card-status={card.status}
      data-card-expanded={expanded}
      data-lifted={linked}
    >
      <header className="flex min-w-0 items-center gap-2">
        <TopicTag topic={topic} />
        <OriginLine card={card} />
        <StateWord linked={linked} badge={face.badge} />
      </header>
      <h3
        id={`${summaryId}-title`}
        className={cn("font-semibold text-fg", large ? "text-base" : "text-sm")}
      >
        {card.title}
      </h3>
      <div className="flex flex-col items-start gap-1">
        <p
          ref={summary}
          id={summaryId}
          className={cn("max-w-3xl text-ui text-fg", !expanded && "line-clamp-3")}
        >
          {card.summary}
        </p>
        {details || clamped ? (
          <button
            type="button"
            onClick={() => setExpanded((current) => !current)}
            aria-expanded={expanded}
            aria-controls={details ? `${summaryId} ${detailsId}` : summaryId}
            aria-label={`${expanded ? "Show less" : "Show more"} of ${card.title}`}
            className="rounded-sm text-xs font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
            data-card-toggle
          >
            {expanded ? "Show less" : "Show more…"}
          </button>
        ) : null}
      </div>
      {details ? (
        <AgentCardDetails
          id={detailsId}
          open={expanded}
          projectId={projectId}
          card={card}
          wide={large}
        />
      ) : null}
      <Resolution card={card} />
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
      {deferOpen ? (
        <fieldset
          className="flex flex-wrap items-center justify-end gap-2"
          aria-label="Not now, until"
        >
          {DEFER_PRESETS.map(({ preset, label }) => (
            <Button
              key={preset}
              size="sm"
              className="rounded-full"
              disabled={busy}
              onClick={() => defer(preset)}
            >
              {label}
            </Button>
          ))}
          <Input
            type="datetime-local"
            aria-label="Not now, until a time"
            className="h-7 w-auto rounded-full"
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
          />
          <Button
            size="sm"
            className="rounded-full"
            disabled={busy || !custom}
            onClick={() => defer("custom", new Date(custom).toISOString())}
          >
            Pick
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full"
            onClick={() => setDeferOpen(false)}
          >
            Cancel
          </Button>
        </fieldset>
      ) : null}
      <footer className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto" data-card-copy-prompt>
          <CopyChangeButton
            text={cardPrompt({ id: card.id, projectId })}
            label="Copy prompt"
            className="rounded-full"
          />
        </span>
        {face.dismiss ? (
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full"
            disabled={busy}
            onClick={() => face.dismiss && dismiss(face.dismiss.action)}
          >
            <X aria-hidden /> Dismiss
          </Button>
        ) : null}
        {face.notNow ? (
          <span className="inline-flex">
            <Button
              size="sm"
              className="rounded-l-full rounded-r-none"
              disabled={busy}
              onClick={() => defer(DEFER_PRESETS[0]?.preset ?? "1h")}
            >
              <Clock aria-hidden /> Not now
            </Button>
            <Button
              size="icon-sm"
              aria-label="Not now until…"
              aria-expanded={deferOpen}
              className="-ml-px rounded-l-none rounded-r-full"
              disabled={busy}
              onClick={() => setDeferOpen((open) => !open)}
            >
              <ChevronDown aria-hidden className="size-3.5" />
            </Button>
          </span>
        ) : null}
        {onReply ? (
          <Button
            size="sm"
            className={cn("rounded-full", linked && "bg-selected text-fg")}
            aria-pressed={linked}
            onClick={() => onReply(card)}
          >
            <Reply aria-hidden /> Reply
          </Button>
        ) : (
          <Link
            href={card.threadHref}
            className={cn(buttonVariants({ size: "sm" }), "rounded-full")}
          >
            <Reply aria-hidden /> Open thread
          </Link>
        )}
        {face.primary ? (
          <Button
            size="sm"
            variant="primary"
            className="rounded-full"
            loading={busy && face.primary.action === "accept"}
            disabled={busy}
            onClick={() => act({ action: face.primary?.action ?? "ack" })}
          >
            {face.primary.label}
          </Button>
        ) : null}
      </footer>
    </article>
  );
}

/**
 * Whether the collapsed summary is cut, measured on the element: its three lines hide text when it
 * scrolls further than it shows. An open card keeps the last measure, so its toggle stays.
 */
function useClamped(
  target: React.RefObject<HTMLElement | null>,
  open: boolean,
  text: string,
): boolean {
  const [clamped, setClamped] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new text is measured again.
  useLayoutEffect(() => {
    const node = target.current;
    if (!node || open) return;
    const measure = () => setClamped(node.scrollHeight > node.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [target, open, text]);
  return clamped;
}

/**
 * Where the card comes from, and when, as one quiet line beside its tag: the member's question,
 * the routine and its trigger, or the agent itself. Its short id ends the line: the id that the
 * card's prompt and the MCP operations name it by.
 */
function OriginLine({ card }: { card: NeedsYouCard }) {
  const origin = card.origin;
  const at = origin?.at ?? card.createdAt;
  const { Icon, text } = originText(origin);
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate" title={text}>
        {text}
      </span>
      <span aria-hidden>·</span>
      <time dateTime={at} className="shrink-0">
        {formatWhen(at)}
      </time>
      <span aria-hidden>·</span>
      <code className="shrink-0 font-mono" title="Card id" data-card-short-id>
        {cardShortId(card.id)}
      </code>
    </p>
  );
}

function originText(origin: NeedsYouCard["origin"]): { Icon: typeof Bot; text: string } {
  if (origin?.kind === "request") {
    return { Icon: MessageSquare, text: `${origin.by ?? "A member"} asked “${origin.text}”` };
  }
  if (origin?.kind === "routine") {
    // A trigger may name a family of events (`scorer.definition.*`): name the family.
    const when = origin.event
      ? `after ${origin.event.replace(/\.\*$/, "")}`
      : TRIGGER_LABEL[origin.trigger];
    return { Icon: Repeat, text: `${origin.name}, ${when}` };
  }
  return { Icon: Bot, text: "The project agent found this" };
}

/**
 * One quiet word at the end of the card's first line: that the text box answers this card, or the
 * card's state when it has one to say (it needs a decision, it is applying, it failed, it is
 * decided). A card with nothing to decide says nothing.
 */
function StateWord({
  linked,
  badge,
}: {
  linked: boolean;
  badge: { label: string; tone: CardBadgeTone };
}) {
  if (linked) {
    return (
      <p className="ml-auto flex shrink-0 items-center gap-1 text-xs font-medium text-fg">
        <Reply aria-hidden className="size-3.5 text-accent-glyph" /> Replying
      </p>
    );
  }
  if (badge.label === "Nothing to decide.") return null;
  return (
    <p className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-fg-muted" data-card-state>
      <span aria-hidden className={cn("size-1.5 rounded-full", STATE_DOT[badge.tone])} />
      {badge.label.replace(/\.$/, "")}
    </p>
  );
}

/** Who resolved the card, how and when; or its failure. Never cut. */
function Resolution({ card }: { card: NeedsYouCard }) {
  if (!card.resolution) return null;
  const who = card.resolution.name ?? card.resolution.by;
  const how =
    card.status === "acknowledged"
      ? "Acked"
      : card.status === "failed"
        ? "Accepted, but it failed,"
        : card.outcome === "rejected"
          ? "Rejected"
          : "Accepted";
  return (
    <div className="text-ui text-fg-muted" data-agent-card-resolution>
      <p>
        {how} by <span className="font-medium text-fg">{who}</span> {SURFACE[card.resolution.via]}{" "}
        on {formatWhen(card.resolution.at)}.
      </p>
      {card.feedback ? <p>Feedback: {card.feedback}</p> : null}
      {card.failure ? <p className="text-danger">{card.failure}</p> : null}
    </div>
  );
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
