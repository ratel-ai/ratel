"use client";

import { Button, IconButton } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Input } from "@ratel/design-system/input";
import { toast } from "@ratel/design-system/toast";
import { useCopyToClipboard } from "@ratel/design-system/use-copy-to-clipboard";
import { ArrowLeft, ArrowRight, CalendarClock } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { CopyChangeButton } from "@/components/console/fixes/CopyChangeButton";
import { GitHubLogo } from "@/components/console/onboarding/flow/steps/brand-logos";
import { cardPrompt } from "@/lib/agents/cards/prompt";
import { fixHref } from "@/lib/views/fixes/href";
import { type CardBadgeTone, cardFace, resolutionWord } from "@/lib/views/home/card-buttons";
import { cardTopic } from "@/lib/views/home/card-topic";
import type { NeedsYouCard, NeedsYouSetup } from "@/lib/views/home/needs-you";
import { AgentCardDetails, cardFixId, hasCardDetails } from "./AgentCardDetails";
import { TOPIC_TINT, TopicTag } from "./AgentCardTopic";
import { FIX_STAGE_TONE, FixCardFace } from "./FixCardFace";

/**
 * One card of the agent: a proposal or a notification. It reads as a card by depth and color, with
 * no border (`surface-lifted`): its surface has the tint of its topic (`cardTopic`), and the tag at
 * its top names the topic. Collapsed it shows the tag, where it comes from and when, its short id,
 * its title, its summary on three lines at most and its actions, words only: Copy prompt (the
 * card's one line for Claude Code, `cardPrompt`, the same line as on the Slack message), Dismiss
 * and Not now quiet, Reply, and the primary button. `Show more…` opens the rest in place: the full summary,
 * the why, the evidence, the visuals and a proposal's change. The actions are Dismiss (at once, no
 * reason asked), Not now (it opens its presets), Reply and one primary button (`cardFace`), which
 * is what says that a card needs a decision. Reply links the agent's text box of
 * the page to the card (`onReply`); the linked card stands higher. Two sizes: `large` on the
 * Overview, `compact` in the floating agent. A `preview` (`AgentCardPreview`) is a card that is not
 * made yet: it draws the buttons of its actions, and none of them does anything or links anywhere.
 *
 * A card that asks about one fix (RTL-2306, `card.fix`) is visual: its first line names the fix's
 * kind and task and ends with the fix's stage ("Ready to apply" only when every gate passes), and
 * in place of the summary it shows the live metric and the eval results side by side
 * (`FixCardFace`). Its summary waits behind `Show more…`, and "Review fix →" is the primary button:
 * it opens the fix's panel, where the person decides. A card that hands a fix to the person's
 * coding agent asks no approval: its primary button copies the fix's prompt and records the
 * hand-off (the card's accept); Review fix is then secondary, and Dismiss is the member's own skip.
 *
 * Ratel's own card (`card.setup`) is an offer to set something up: its primary button is a link to
 * the page that does it, and a quiet Dismiss stands apart from it. No agent made it, so it has no
 * Copy prompt, no Reply and no time.
 */

/** The mark of the service a card of Ratel's own connects, on its button. */
const SETUP_ICON: Record<NeedsYouSetup["id"], ReactNode> = {
  connect_github: <GitHubLogo />,
};

export type StackSize = "large" | "compact";

export type DeferChoice = {
  preset: "1h" | "tomorrow_9" | "next_monday_9" | "custom";
  until?: string;
};

export type CardActInput =
  | { action: "accept" | "ack" | "skip" | "reject" }
  | { action: "defer"; defer: DeferChoice & { timeZone?: string } };

export type CardActResult = { ok: true; card: NeedsYouCard } | { ok: false; error: string };

/**
 * The setup: a Reply asks the agent for the card's next version, a card that
 * replaces it, instead of a conversation. While it works the card shimmers.
 */
export type CardRevision = {
  /** The agent is making the next version. */
  revising: boolean;
  /** This card is the next version of one the member replied on. */
  replaced: boolean;
};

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
  { preset: "tomorrow_9", label: "Tomorrow 9:00" },
  { preset: "next_monday_9", label: "Monday 9:00" },
];

export function AgentCard({
  projectId,
  card,
  size,
  onAct,
  onDismiss,
  onReply,
  linked = false,
  dismissError,
  defaultExpanded = false,
  linkedLabel = "Replying",
  revision,
  nav,
  ghost = false,
  preview = false,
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
  /** The card opens with its details shown. */
  defaultExpanded?: boolean;
  /** The word beside the tag while the text box answers this card. */
  linkedLabel?: string;
  /** The setup: a Reply makes the card's next version, which takes its place. */
  revision?: CardRevision;
  /** At the end of the card's first line: the pile's Previous and Next, in the floating agent. */
  nav?: ReactNode;
  /**
   * Only drawn to be measured (the floating agent's pile takes the height of its tallest card):
   * not a card of the page, so nothing that looks for cards finds it.
   */
  ghost?: boolean;
  /** A card that is not made yet: its buttons are drawn and disabled, and it has no link. */
  preview?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [deferOpen, setDeferOpen] = useState(false);
  const notNowButton = useRef<HTMLButtonElement>(null);
  const firstPreset = useRef<HTMLButtonElement>(null);
  // The focus follows the row that takes the place of the other.
  const openDefer = (open: boolean) => {
    setDeferOpen(open);
    setPicking(false);
    requestAnimationFrame(() => (open ? firstPreset : notNowButton).current?.focus());
  };
  const [custom, setCustom] = useState("");
  // Not now's own time, in the place of its presets.
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actError, setActError] = useState<string | null>(null);
  // The row of actions fades only when it changes places with Not now: a card that
  // arrives (the next one of a pile) shows its row at once.
  const barSwapped = useRef(false);
  if (deferOpen) barSwapped.current = true;
  const barIn = barSwapped.current ? "card-bar-in " : "";
  const summaryId = useId();
  const detailsId = useId();
  const summary = useRef<HTMLParagraphElement>(null);
  const clamped = useClamped(summary, expanded, card.summary);
  const face = cardFace(onAct || preview ? card : { ...card, actions: [] });
  // A preview's buttons do nothing.
  const still = busy || preview;
  const topic = cardTopic(card);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const details = hasCardDetails(card);
  const fixId = cardFixId(card);
  // The visual face of a fix card; the preview and a card whose fix could not be read have none.
  const fixFace = !preview ? card.fix : null;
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
      data-card={ghost ? undefined : card.id}
      data-card-ghost={ghost ? "" : undefined}
      data-card-status={card.status}
      data-card-expanded={expanded}
      data-lifted={linked}
      data-revising={revision?.revising ? "" : undefined}
    >
      <header className="flex min-w-0 items-center gap-2">
        <TopicTag topic={topic} />
        {fixFace ? <FixLine kind={fixFace.kindLabel} task={fixFace.task} /> : null}
        {card.setup ? null : <OriginLine card={card} />}
        <div className="ml-auto flex shrink-0 items-center gap-2 empty:hidden">
          {revision?.revising ? (
            <p className="agent-shimmer shrink-0 text-xs font-medium" role="status">
              Updating…
            </p>
          ) : fixFace && !linked && card.status === "open" ? (
            <p
              className={cn("shrink-0 text-xs font-medium", FIX_STAGE_TONE[fixFace.stage.tone])}
              data-card-fix-stage={fixFace.stage.code}
            >
              {fixFace.stage.label}
            </p>
          ) : (
            <StateWord linked={linked} label={linkedLabel} badge={face.badge} />
          )}
          {nav}
        </div>
      </header>
      {revision?.replaced ? <VersionLine /> : null}
      <h3
        id={`${summaryId}-title`}
        className={cn("font-semibold text-fg", large ? "text-base" : "text-sm")}
      >
        <span data-card-words>{card.title}</span>
      </h3>
      {fixFace ? <FixCardFace fix={fixFace} wide={large} /> : null}
      <div className="flex flex-col items-start gap-1">
        <p
          ref={summary}
          id={summaryId}
          className={cn(
            "max-w-3xl text-ui text-fg",
            !expanded && "line-clamp-3",
            // A fix card shows its face; its words wait behind Show more.
            fixFace && !expanded && "hidden",
          )}
        >
          <span data-card-words>{card.summary}</span>
        </p>
        {details || clamped || fixFace ? (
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
          preview={preview}
        />
      ) : null}
      <Resolution card={card} />
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
      {/* Not now opens its presets in the place of the actions, and Back brings them back. */}
      {deferOpen ? (
        <fieldset
          key="defer"
          // One row: the presets, or the field for a time of one's own in their place.
          className={`${barIn}mt-auto flex min-w-0 items-center justify-end gap-1.5`}
          aria-label="Not now, until"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            if (picking) setPicking(false);
            else openDefer(false);
          }}
        >
          <IconButton
            size="icon-sm"
            variant="ghost"
            label={picking ? "Back to the times" : "Back to the actions"}
            className="mr-auto shrink-0 rounded-full text-fg-muted"
            icon={<ArrowLeft aria-hidden />}
            onClick={() => (picking ? setPicking(false) : openDefer(false))}
          />
          {picking ? (
            <>
              <Input
                type="datetime-local"
                aria-label="Not now, until a time"
                className="h-7 w-auto min-w-0 rounded-full"
                value={custom}
                onChange={(event) => setCustom(event.target.value)}
                autoFocus
              />
              <Button
                size="sm"
                className="shrink-0 rounded-full"
                disabled={busy || !custom}
                onClick={() => defer("custom", new Date(custom).toISOString())}
              >
                Not now
              </Button>
            </>
          ) : (
            <>
              {DEFER_PRESETS.map(({ preset, label }, index) => (
                <Button
                  key={preset}
                  ref={index === 0 ? firstPreset : undefined}
                  size="sm"
                  className="shrink-0 rounded-full whitespace-nowrap"
                  disabled={busy}
                  onClick={() => defer(preset)}
                >
                  {label}
                </Button>
              ))}
              <IconButton
                size="icon-sm"
                variant="ghost"
                label="Pick a time"
                className="shrink-0 rounded-full text-fg-muted"
                icon={<CalendarClock aria-hidden />}
                onClick={() => setPicking(true)}
              />
            </>
          )}
        </fieldset>
      ) : card.setup ? (
        <footer key="setup" className="mt-auto flex flex-wrap items-center justify-between gap-2">
          {face.dismiss ? (
            <Button
              size="sm"
              variant="ghost"
              className="-ml-2.5 rounded-full font-normal text-fg-subtle"
              aria-label={`Dismiss: ${card.title}`}
              disabled={still}
              onClick={() => face.dismiss && dismiss(face.dismiss.action)}
            >
              Dismiss
            </Button>
          ) : null}
          <Link
            href={card.setup.href}
            className={cn(
              buttonVariants({ size: "sm", variant: "primary" }),
              "ml-auto rounded-full",
            )}
            data-card-setup={card.setup.id}
          >
            {SETUP_ICON[card.setup.id]}
            {card.setup.label}
          </Link>
        </footer>
      ) : (
        // At the bottom, also in a card made taller than its words (the floating agent's pile).
        <footer
          key="actions"
          className={`${barIn}mt-auto flex flex-wrap items-center justify-end gap-2`}
        >
          {/* A hand-off copies the fix's own prompt: one copy button, not two. */}
          <span className="mr-auto" data-card-copy-prompt>
            {face.handoff ? null : (
              <CopyChangeButton
                text={cardPrompt({ id: card.id, projectId })}
                label="Copy prompt"
                className="rounded-full"
                disabled={preview}
              />
            )}
          </span>
          {face.dismiss ? (
            <Button
              size="sm"
              variant="ghost"
              className="rounded-full text-fg-muted"
              disabled={still}
              onClick={() => face.dismiss && dismiss(face.dismiss.action)}
            >
              Dismiss
            </Button>
          ) : null}
          {face.notNow ? (
            <Button
              ref={notNowButton}
              size="sm"
              variant="ghost"
              className="rounded-full text-fg-muted"
              disabled={still}
              onClick={() => openDefer(true)}
            >
              Not now
            </Button>
          ) : null}
          {preview ? (
            <Button size="sm" className="rounded-full" disabled>
              Reply
            </Button>
          ) : onReply ? (
            <Button
              size="sm"
              className={cn("rounded-full", linked && "bg-selected text-fg")}
              aria-pressed={linked}
              disabled={revision?.revising}
              onClick={() => onReply(card)}
            >
              Reply
            </Button>
          ) : card.threadHref ? (
            <Link
              href={card.threadHref}
              className={cn(buttonVariants({ size: "sm" }), "rounded-full")}
            >
              Open thread
            </Link>
          ) : null}
          {face.handoff ? (
            <HandoffButton
              handoff={face.handoff}
              busy={busy}
              disabled={still || revision?.revising === true}
              onCopied={() => act({ action: "accept" })}
            />
          ) : null}
          {face.primary ? (
            <Button
              size="sm"
              // A fix card's primary button is Review fix: the decision is made on the panel.
              variant={fixFace ? "secondary" : "primary"}
              className="rounded-full"
              loading={busy && face.primary.action === "accept"}
              disabled={still || revision?.revising}
              onClick={() => act({ action: face.primary?.action ?? "ack" })}
            >
              {face.primary.label}
            </Button>
          ) : null}
          {fixId && !preview ? (
            // RTL-2302: the card asks about one fix; its panel shows the change and the evidence.
            <Link
              href={fixHref(projectId, { peek: fixId })}
              // Without a face (the fix could not be read) the card's own primary button stays.
              className={cn(
                buttonVariants({
                  size: "sm",
                  variant: fixFace && !face.handoff ? "primary" : "secondary",
                }),
                "rounded-full",
              )}
              data-card-review-fix
            >
              Review fix
              <ArrowRight aria-hidden className="size-3.5" />
            </Link>
          ) : null}
        </footer>
      )}
    </article>
  );
}

/**
 * A fix's hand-off on its card: the prompt goes to the clipboard first, and only then is the
 * hand-off recorded (the card's accept). A blocked clipboard records nothing.
 */
function HandoffButton({
  handoff,
  busy,
  disabled,
  onCopied,
}: {
  handoff: { label: string; text: string };
  busy: boolean;
  disabled: boolean;
  onCopied: () => void;
}) {
  const { copyToClipboard } = useCopyToClipboard();
  return (
    <Button
      size="sm"
      variant="primary"
      className="rounded-full"
      loading={busy}
      disabled={disabled}
      data-card-handoff
      onClick={() => {
        void copyToClipboard(handoff.text).then((copied) => {
          if (copied) onCopied();
          else
            toast({
              title: "Couldn't copy the prompt",
              description: "Your browser blocked the clipboard. Try again.",
              tone: "danger",
            });
        });
      }}
    >
      {handoff.label}
    </Button>
  );
}

/** The fix's kind and the task it touches, beside the tag of a fix card. */
function FixLine({ kind, task }: { kind: string; task: string | null }) {
  const text = task ? `${kind} · ${task}` : kind;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted" data-card-fix-line>
      <span aria-hidden>·</span>
      <span className="min-w-0 truncate" title={text}>
        {text}
      </span>
    </p>
  );
}

/** The line of a card that took the place of the one the member edited. */
function VersionLine() {
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted" data-card-version>
      <span className="shrink-0 font-medium text-fg">New version</span>
      <span className="min-w-0 truncate">· from your edit, in place of the card before</span>
    </p>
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
 * Where the card comes from, and when, as one quiet line beside its tag: the member's question or
 * the routine; a card the agent found by itself says only when. No id: the card's short id is for
 * Claude, in the copied prompt and the MCP operations, and a person never matches ids to read it.
 */
function OriginLine({ card }: { card: NeedsYouCard }) {
  const origin = card.origin;
  const at = origin?.at ?? card.createdAt;
  const text = originText(origin);
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-subtle">
      {text ? (
        <>
          <span className="min-w-0 truncate" title={text}>
            {text}
          </span>
          <span aria-hidden>·</span>
        </>
      ) : null}
      <time dateTime={at} className="shrink-0" title={formatWhen(at)} suppressHydrationWarning>
        {formatAgo(at)}
      </time>
    </p>
  );
}

function originText(origin: NeedsYouCard["origin"]): string | null {
  if (origin?.kind === "request") return `${origin.by ?? "A member"} asked “${origin.text}”`;
  if (origin?.kind === "routine") return origin.name;
  return null;
}

/**
 * One quiet word at the end of the card's first line: that the text box answers this card, or the
 * card's state when it has one to say (it needs a decision, it is applying, it failed, it is
 * decided). A card with nothing to decide says nothing.
 */
function StateWord({
  linked,
  label,
  badge,
}: {
  linked: boolean;
  label: string;
  badge: { label: string; tone: CardBadgeTone };
}) {
  if (linked) {
    return <p className="shrink-0 text-xs font-medium text-fg">{label}</p>;
  }
  // A decision is said by the primary button; nothing to decide says nothing.
  if (badge.tone === "decide" || badge.label === "Nothing to decide.") return null;
  return (
    <p className="flex shrink-0 items-center gap-1.5 text-xs text-fg-muted" data-card-state>
      <span aria-hidden className={cn("size-1.5 rounded-full", STATE_DOT[badge.tone])} />
      {badge.label.replace(/\.$/, "")}
    </p>
  );
}

/** Who resolved the card, how and when; or its failure. Never cut. */
function Resolution({ card }: { card: NeedsYouCard }) {
  if (!card.resolution) return null;
  const who = card.resolution.name ?? card.resolution.by;
  const how = resolutionWord(card);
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

/** How long ago, in one short word: now, 5m, 3h, 2d, then the date. */
function formatAgo(iso: string, now = Date.now()): string {
  const minutes = Math.round((now - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
