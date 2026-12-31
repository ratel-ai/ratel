"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { Button, IconButton } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Input } from "@ratel/design-system/input";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ratel/design-system/menu";
import {
  SplitCard,
  SplitCardText,
  SplitCardTitle,
  SplitCardTopic,
} from "@ratel/design-system/split-card";
import { toast } from "@ratel/design-system/toast";
import { useCopyToClipboard } from "@ratel/design-system/use-copy-to-clipboard";
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Copy,
  Ellipsis,
  MessageSquare,
  X,
} from "lucide-react";
import Link from "next/link";
import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { GitHubLogo } from "@/components/console/onboarding/setup/brand-logos";
import { cardPrompt } from "@/lib/agents/cards/prompt";
import { fixHref } from "@/lib/views/fixes/href";
import { type CardBadgeTone, cardFace, resolutionWord } from "@/lib/views/home/card-buttons";
import { cardPictogram } from "@/lib/views/home/card-paper";
import { cardTopic, topicWords } from "@/lib/views/home/card-topic";
import type { NeedsYouCard, NeedsYouSetup } from "@/lib/views/home/needs-you";
import { AgentCardDetails, cardFixId, hasMore } from "./AgentCardDetails";
import { useCardLook, usePaperOf } from "./CardLook";
import {
  CardEvidence,
  CardEvidencePreview,
  type CardEvidenceView,
  useEvidenceView,
} from "./evidence/CardEvidence";
import { FIX_STAGE_TONE } from "./FixCardFace";
import { type CardGrowth, HudCard } from "./hud/HudCard";
import { CardPicture, showsPicture } from "./picture/CardPicture";

/**
 * One card of the agent: its message at the left and the proof beside it (`SplitCard`,
 * `CardEvidence`). The message stands on the paper of its type (`cardPaper`). Its first line says what
 * it is about (a pictogram, the type and the subject), how severe it is when that is high, its state
 * and its age. Under it is a picture of the card's own data (`CardPicture`), then the conclusion,
 * why, and the actions. In the `plain` look (`useCardLook`) the message has no paper and no picture:
 * it says who speaks and when (`PlainHead`), and its topic has a dot in the color of its severity.
 * The actions: Not now (it opens its
 * presets), Reply and one primary button (`cardFace`), which is what says that a card needs a
 * decision. The menu has the rest: Copy prompt (the card's one line for Claude Code, `cardPrompt`,
 * the same line as on the Slack message) and Dismiss, at once and with no reason asked. Reply links
 * the agent's text box of the page to the card (`onReply`). A card with only text is as wide as its
 * message.
 *
 * Two sizes: `large` on the Overview, `compact` in the floating agent, always one column: a small
 * picture of the evidence that a button opens in place. A `preview` (`AgentCardPreview`) is a card
 * that is not made yet: it draws the buttons of its actions, and none of them does anything or
 * links anywhere.
 *
 * A card that asks about one fix (RTL-2306, `card.fix`) shows the fix's stage beside the menu
 * ("Ready to apply" only when every gate passes), and "Review fix →" is its primary button: it
 * opens the fix's panel, where the person decides. A card that hands a fix to the person's coding
 * agent asks no approval: its primary button copies the fix's prompt and records the hand-off (the
 * card's accept); Review fix is then secondary, and Dismiss is the member's own skip.
 *
 * Ratel's own card (`card.setup`) is a step to set the project up, or an offer: its primary button is
 * a link to the page that does it (the Overview draws the steps itself, `SetupNodes`), and an offer has a quiet
 * Dismiss that stands apart from it. No agent made it, so it has no
 * Copy prompt, no Reply and no time.
 */

/** The mark of the service a card of Ratel's own connects, on its button. */
const SETUP_ICON: Readonly<Record<NeedsYouSetup["id"], ReactNode>> = {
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

/** What a card is made of, for a frame of its own (`frame`). */
export type CardParts = {
  card: NeedsYouCard;
  /** What the card is about, in the words of its look (`topicWords`). */
  topic: ReturnType<typeof topicWords>;
  /** For the element of the card: what the page looks for, and its name. */
  article: Pick<ComponentProps<"article">, "tabIndex" | "aria-labelledby"> &
    Record<`data-${string}`, string | boolean | undefined>;
  title: { id: string; ref: Ref<HTMLHeadingElement> };
  summary: { id: string; ref: Ref<HTMLParagraphElement> };
  /** The card says how severe it is, in a word that shows. */
  severe: boolean;
  /** For a screen reader too when it does not show. */
  severity: ReactNode;
  /** Null when the card has no state to say. */
  state: ReactNode;
  age: ReactNode;
  menu: ReactNode;
  /** It took the place of the card that the member edited. */
  version: ReactNode;
  /** Under the text: who resolved it, its failure, and what a press could not do. */
  outcome: ReactNode;
  /** Null when the card has nothing to press. */
  actions: ReactNode;
  view: CardEvidenceView | null;
  /** The evidence with its Details; null for a card with only text. */
  evidence: ReactNode;
  /** The title or the text does not fit its lines. */
  cut: { title: boolean; summary: boolean };
};

export function AgentCard({
  projectId,
  card,
  size,
  onAct,
  onDismiss,
  onReply,
  onSetup,
  linked = false,
  dismissError,
  linkedLabel = "Replying",
  revision,
  nav,
  ghost = false,
  front = true,
  behind = false,
  preview = false,
  frame,
  growth,
  next = false,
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
  /** The link of Ratel's own card was used: the floating agent closes, also on the page it goes to. */
  onSetup?: () => void;
  /** The agent's text box answers this card now. */
  linked?: boolean;
  /** Why the card is back: its dismiss did not go through. */
  dismissError?: string;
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
  /** In front of its pile: behind, its opened evidence closes. */
  front?: boolean;
  /** Further back in a pile, where its evidence does not show: it is not read yet. */
  behind?: boolean;
  /** A card that is not made yet: its buttons are drawn and disabled, and it has no link. */
  preview?: boolean;
  /** Draws the card from its parts (the deck); absent, it is a `SplitCard`. */
  frame?: (parts: CardParts) => ReactNode;
  /** A small card of the deck is open or closed with its pile; absent, on its own. */
  growth?: CardGrowth;
  /** Behind, but a press can bring it to the front now: it has its words and its picture. */
  next?: boolean;
}) {
  // Everything the card holds: in the place of the evidence, or under the text of a card with none.
  const [details, setDetails] = useState(false);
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
  const clamped = useClamped(summary, details, card.summary, behind);
  const title = useRef<HTMLHeadingElement>(null);
  const titleCut = useClamped(title, false, card.title, behind);
  const evidence = useEvidenceView(card, { wanted: !behind && !ghost, preview });
  const face = cardFace(onAct || preview ? card : { ...card, actions: [] });
  // A preview's buttons do nothing.
  const still = busy || preview;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fixId = cardFixId(card);
  // The visual face of a fix card; the preview and a card whose fix could not be read have none.
  const fixFace = !preview ? card.fix : null;
  const error = actError ?? dismissError ?? null;
  const large = size === "large";
  const look = useCardLook();
  const deck = look === "deck";
  const paper = usePaperOf()(card);
  const action = large ? "md" : "sm";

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

  const revising = revision?.revising === true;
  const state = revising ? (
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
  );
  // With Not now in the row, Dismiss is in the menu; without it, Dismiss is the quiet button.
  const menu = card.setup ? null : (
    <CardMenu
      title={card.title}
      prompt={face.handoff ? null : cardPrompt({ id: card.id, projectId })}
      onDismiss={
        face.dismiss && face.notNow ? () => face.dismiss && dismiss(face.dismiss.action) : null
      }
      disabled={still}
    />
  );
  const picture =
    deck && showsPicture(card, evidence) ? (
      <CardPicture card={card} view={evidence} compact={!large} />
    ) : null;
  // On a phone the severity and the state take the room of the age.
  const said = !deck
    ? false
    : linked || revising || Boolean(fixFace) || SEVERITY[card.severity].shown;
  const age = card.setup ? null : (
    <Age
      at={card.origin?.at ?? card.createdAt}
      className={said ? "@max-[440px]/split:hidden" : undefined}
    />
  );

  const article = {
    // Takes the focus when the card before it leaves the stack.
    tabIndex: -1,
    "aria-labelledby": `${summaryId}-title`,
    "data-card": ghost ? undefined : card.id,
    "data-card-ghost": ghost ? "" : undefined,
    "data-card-status": card.status,
    "data-lifted": linked,
    "data-revising": revising ? "" : undefined,
  };
  const proof = evidence ? (
    <CardEvidence
      id={detailsId}
      projectId={projectId}
      card={card}
      view={evidence}
      details={details}
      onDetails={setDetails}
      preview={preview}
      updating={revising}
      cut={clamped}
      titleCut={titleCut}
    />
  ) : undefined;
  const outcome = (
    <>
      <Resolution card={card} />
      {error ? (
        <p role="alert" className="mt-3 text-ui text-danger">
          {error}
        </p>
      ) : null}
    </>
  );

  if (frame || (deck && !large)) {
    const parts: CardParts = {
      card,
      topic: topicWords(card, look),
      article,
      title: { id: `${summaryId}-title`, ref: title },
      summary: { id: summaryId, ref: summary },
      severe: !card.setup && SEVERITY[card.severity].shown === true,
      severity: <SeverityWord card={card} />,
      state: revising || linked || fixFace || saysState(face.badge) ? state : null,
      age,
      menu,
      version: revision?.replaced ? <VersionLine /> : null,
      outcome,
      actions: actions(),
      view: evidence,
      evidence: proof,
      cut: { title: titleCut, summary: clamped },
    };
    if (frame) return frame(parts);
    return (
      <HudCard
        projectId={projectId}
        parts={parts}
        nav={nav}
        front={front}
        bare={behind && !ghost && !next}
        growth={growth}
      />
    );
  }
  const under = UNDER[deck ? "deck" : "plain"][size];

  return (
    <SplitCard
      compact={!large}
      className={large ? undefined : "max-h-[min(70vh,34rem)] overflow-y-auto"}
      {...article}
      actions={actions()}
      away={!front}
      tall={evidence?.plan.reads}
      paper={paper}
      picture={picture}
      preview={
        evidence && !large && !picture ? (
          <CardEvidencePreview card={card} view={evidence} />
        ) : undefined
      }
      head={
        deck ? (
          <header className="flex min-h-7 min-w-0 items-center gap-3">
            <CardTopicLine card={card} />
            <div className="ml-auto flex shrink-0 items-center gap-3">
              <SeverityWord card={card} />
              {state}
              {age}
              {nav}
              {menu}
            </div>
          </header>
        ) : undefined
      }
      evidence={proof}
    >
      {deck ? null : (
        <PlainHead card={card} large={large} age={age}>
          {state}
          {nav}
          {menu}
        </PlainHead>
      )}
      {revision?.replaced ? <VersionLine className={deck ? "mb-1.5" : "mt-2"} /> : null}
      <SplitCardTitle
        ref={title}
        id={`${summaryId}-title`}
        compact={!large}
        className={under.title}
        title={card.title}
      >
        <span data-card-words>{card.title}</span>
      </SplitCardTitle>
      {evidence || !details ? (
        <SplitCardText ref={summary} id={summaryId} compact={!large} className={under.text}>
          <span data-card-words>{card.summary}</span>
        </SplitCardText>
      ) : (
        <div className={under.text}>
          <AgentCardDetails
            id={detailsId}
            projectId={projectId}
            card={card}
            preview={preview}
            title={titleCut}
          />
        </div>
      )}
      {!evidence && (clamped || titleCut || details || hasMore(card, null)) ? (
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
      {outcome}
    </SplitCard>
  );

  /** The row of actions, or the times of Not now in its place; null when the card has none. */
  function actions() {
    // Not now opens its presets in the place of the actions, and Back brings them back.
    if (deferOpen) {
      return (
        <fieldset
          key="defer"
          // One row: the presets, or the field for a time of one's own in their place.
          className={`${barIn}flex w-full min-w-0 flex-wrap items-center justify-end gap-1.5 py-3`}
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
      );
    }
    if (card.setup) {
      return (
        <footer key="setup" className="flex w-full flex-wrap items-center justify-between gap-2">
          {face.dismiss && !card.setup.progress ? (
            <Button
              size="sm"
              variant="ghost"
              className="-ml-2.5 rounded-full font-normal text-fg-subtle"
              data-quiet=""
              aria-label={`Dismiss: ${card.title}`}
              disabled={still}
              onClick={() => face.dismiss && dismiss(face.dismiss.action)}
            >
              Dismiss
            </Button>
          ) : null}
          <Link
            href={card.setup.href}
            onClick={onSetup}
            className={cn(
              buttonVariants({ size: "sm", variant: "primary" }),
              "ml-auto rounded-full",
            )}
            data-card-setup={card.setup.id}
          >
            {/* A step of the setup is done on the Overview: only the offer goes to GitHub's page. */}
            {card.setup.progress ? null : SETUP_ICON[card.setup.id]}
            {card.setup.label}
          </Link>
        </footer>
      );
    }
    const review = fixId && !preview;
    const reply = preview || onReply || card.threadHref;
    if (!face.notNow && !face.dismiss && !reply && !face.handoff && !face.primary && !review) {
      return null;
    }
    // Four buttons, or long words, in the width of a message: Reply is its icon.
    const crowded = Boolean(face.primary && (review || face.primary.label.length > LONG_LABEL));
    return (
      <footer
        key="actions"
        className={`${barIn}flex w-full flex-wrap items-center justify-end gap-2 py-2`}
      >
        <span className="mr-auto -ml-2.5" data-quiet="">
          {face.notNow ? (
            <Button
              ref={notNowButton}
              size="sm"
              variant="ghost"
              className="rounded-full font-normal text-fg-muted"
              disabled={still}
              onClick={() => openDefer(true)}
            >
              Not now
            </Button>
          ) : face.dismiss ? (
            <Button
              size="sm"
              variant="ghost"
              className="rounded-full font-normal text-fg-muted"
              disabled={still}
              onClick={() => face.dismiss && dismiss(face.dismiss.action)}
            >
              Dismiss
            </Button>
          ) : null}
        </span>
        {preview ? (
          <Button size={action} className="rounded-full" disabled>
            Reply
          </Button>
        ) : onReply ? (
          crowded ? (
            <IconButton
              label="Reply"
              variant="secondary"
              className={cn("rounded-full", linked && "bg-selected text-fg")}
              aria-pressed={linked}
              disabled={revising}
              icon={<MessageSquare aria-hidden />}
              onClick={() => onReply(card)}
            />
          ) : (
            <Button
              size={action}
              className={cn("rounded-full", linked && "bg-selected text-fg")}
              aria-pressed={linked}
              disabled={revising}
              onClick={() => onReply(card)}
            >
              Reply
            </Button>
          )
        ) : card.threadHref ? (
          <Link
            href={card.threadHref}
            className={cn(buttonVariants({ size: action }), "rounded-full")}
          >
            Open thread
          </Link>
        ) : null}
        {face.handoff ? (
          <HandoffButton
            handoff={face.handoff}
            size={action}
            busy={busy}
            disabled={still || revising}
            onCopied={() => act({ action: "accept" })}
          />
        ) : null}
        {face.primary ? (
          <Button
            size={action}
            // A fix card's primary button is Review fix: the decision is made on the panel.
            variant={fixFace ? "secondary" : "primary"}
            className="rounded-full"
            loading={busy && face.primary.action === "accept"}
            disabled={still || revising}
            onClick={() => act({ action: face.primary?.action ?? "ack" })}
          >
            {face.primary.label}
          </Button>
        ) : null}
        {review ? (
          // RTL-2302: the card asks about one fix; its panel shows the change and the evidence.
          <Link
            href={fixHref(projectId, { peek: fixId })}
            // Without a face (the fix could not be read) the card's own primary button stays.
            className={cn(
              buttonVariants({
                size: action,
                variant: fixFace && !face.handoff ? "primary" : "secondary",
              }),
              "rounded-full",
            )}
            data-card-review-fix
          >
            Review fix
            {crowded ? null : <ArrowRight aria-hidden className="size-3.5" />}
          </Link>
        ) : null}
      </footer>
    );
  }
}

/**
 * A fix's hand-off on its card: the prompt goes to the clipboard first, and only then is the
 * hand-off recorded (the card's accept). A blocked clipboard records nothing.
 */
function HandoffButton({
  handoff,
  size,
  busy,
  disabled,
  onCopied,
}: {
  handoff: { label: string; text: string };
  size: "sm" | "md";
  busy: boolean;
  disabled: boolean;
  onCopied: () => void;
}) {
  const { copyToClipboard } = useCopyToClipboard();
  return (
    <Button
      size={size}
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

/** The actions of a card that are not a button of it. */
function CardMenu({
  title,
  prompt,
  onDismiss,
  disabled,
}: {
  title: string;
  /** The card's one line for Claude Code; null when the card has a copy button of its own. */
  prompt: string | null;
  onDismiss: (() => void) | null;
  disabled: boolean;
}) {
  const { copyToClipboard } = useCopyToClipboard();
  if (!prompt && !onDismiss) return null;
  return (
    <Menu>
      <MenuTrigger
        disabled={disabled}
        aria-label={`More actions of ${title}`}
        className={cn(
          buttonVariants({ size: "icon-sm", variant: "ghost" }),
          "-mr-1.5 rounded-full text-fg-subtle",
        )}
        data-card-menu
      >
        <Ellipsis aria-hidden />
      </MenuTrigger>
      <MenuContent align="end">
        {prompt ? (
          <MenuItem
            icon={<Copy aria-hidden />}
            onClick={() => {
              void copyToClipboard(prompt).then((copied) =>
                toast(
                  copied
                    ? { title: "Prompt copied", description: "Paste it in Claude Code." }
                    : {
                        title: "Couldn't copy the prompt",
                        description: "Your browser blocked the clipboard. Try again.",
                        tone: "danger",
                      },
                ),
              );
            }}
            data-card-copy-prompt
          >
            Copy prompt
          </MenuItem>
        ) : null}
        {onDismiss ? (
          <MenuItem icon={<X aria-hidden />} onClick={onDismiss} data-card-dismiss>
            Dismiss
          </MenuItem>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

/** The space over the title and over the text. */
const UNDER = {
  deck: { large: { title: "", text: "mt-2.5" }, compact: { title: "", text: "mt-1" } },
  plain: {
    large: { title: "mt-2", text: "mt-3" },
    compact: { title: "mt-1.5", text: "mt-1.5" },
  },
} as const;

/** The first lines in the `plain` look: who speaks and when, then what the card is about. */
function PlainHead({
  card,
  large,
  age,
  children,
}: {
  card: NeedsYouCard;
  large: boolean;
  age: ReactNode;
  /** At the end of the first line. */
  children: ReactNode;
}) {
  const topic = <CardTopicLine card={card} />;
  return (
    <>
      <header className="flex min-h-7 min-w-0 items-center gap-2.5">
        {large ? (
          <p className="flex min-w-0 items-center gap-2 text-ui">
            <BadgerMark className="h-3 w-auto shrink-0 text-brand-cream" />
            <span className="truncate font-medium text-fg">
              {card.setup ? "Ratel" : "Ratel agent"}
            </span>
            {age}
          </p>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            {topic}
            {age}
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1 empty:hidden">{children}</div>
      </header>
      {large ? <div className="mt-5">{topic}</div> : null}
    </>
  );
}

/**
 * What the card is about: its type as a shape and a word, then its subject. In the `plain` look the
 * shape is a dot in the color of the card's severity.
 */
export function CardTopicLine({ card }: { card: NeedsYouCard }) {
  const look = useCardLook();
  const severity = card.setup ? null : SEVERITY[card.severity];
  const sign =
    look === "deck"
      ? { pictogram: cardPictogram(card) }
      : { dot: severity?.dot, label: severity ? severityLabel(severity) : undefined };
  return (
    <span className="flex min-w-0" data-card-topic={cardTopic(card).id}>
      <SplitCardTopic words={topicWords(card, look)} {...sign} />
    </span>
  );
}

/** How severe the card is: a word for a high one, and for a screen reader each one. */
function SeverityWord({ card }: { card: NeedsYouCard }) {
  if (card.setup) return null;
  const { word, shown } = SEVERITY[card.severity];
  return shown ? (
    <p className="text-xs font-medium text-fg" data-card-severity={card.severity}>
      {word}
      <span className="sr-only"> severity</span>
    </p>
  ) : (
    <span className="sr-only">{word}</span>
  );
}

type Severity = { word: string; shown?: true; dot: string };

const SEVERITY: Record<NeedsYouCard["severity"], Severity> = {
  info: { word: "For information", dot: "bg-fg-faint" },
  low: { word: "Low severity", dot: "bg-info" },
  medium: { word: "Medium severity", dot: "bg-warning" },
  high: { word: "High", shown: true, dot: "bg-accent-mark" },
  critical: { word: "Critical", shown: true, dot: "bg-danger" },
};

const severityLabel = ({ word, shown }: Severity) => (shown ? `${word} severity` : word);

/** The line of a card that took the place of the one the member edited. */
function VersionLine({ className }: { className?: string }) {
  return (
    <p
      className={cn("flex min-w-0 items-center gap-1.5 text-xs text-fg-muted", className)}
      data-card-version
    >
      <span className="shrink-0 font-medium text-fg">New version</span>
      <span className="min-w-0 truncate">· from your edit, in place of the card before</span>
    </p>
  );
}

/** The letters of a primary button that leave no room for the word Reply. */
const LONG_LABEL = 18;

/** A tight line's glyphs reach this far past their box: no line is hidden for it. */
const GLYPH_PX = 8;

/**
 * Whether the collapsed summary is cut, measured on the element: its three lines hide text when it
 * scrolls further than it shows. An open card keeps the last measure, so its toggle stays.
 */
function useClamped(
  target: React.RefObject<HTMLElement | null>,
  open: boolean,
  text: string,
  /** In the deck a card further back has no words yet. */
  behind: boolean,
): boolean {
  const [clamped, setClamped] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new text, or one that comes, is measured again.
  useLayoutEffect(() => {
    const node = target.current;
    if (!node || open) return;
    const measure = () => setClamped(node.scrollHeight > node.clientHeight + GLYPH_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [target, open, text, behind]);
  return clamped;
}

/** When the card was made, or when the member asked for it. */
function Age({ at, className }: { at: string; className?: string }) {
  return (
    <time
      dateTime={at}
      className={cn("shrink-0 text-xs whitespace-nowrap text-fg-subtle", className)}
      title={formatWhen(at)}
      suppressHydrationWarning
    >
      {formatAgo(at)}
    </time>
  );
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
  const end = useCardLook() === "plain" && "pr-1";
  if (linked) {
    return <p className={cn("shrink-0 text-xs font-medium text-fg", end)}>{label}</p>;
  }
  // A decision is said by the primary button; nothing to decide says nothing.
  if (!saysState(badge)) return null;
  return (
    <p
      className={cn("flex shrink-0 items-center gap-1.5 text-xs text-fg-muted", end)}
      data-card-state
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", STATE_DOT[badge.tone])} />
      {badge.label.replace(/\.$/, "")}
    </p>
  );
}

const saysState = (badge: { label: string; tone: CardBadgeTone }) =>
  badge.tone !== "decide" && badge.label !== "Nothing to decide.";

/** Who resolved the card, how and when; or its failure. Never cut. */
function Resolution({ card }: { card: NeedsYouCard }) {
  if (!card.resolution) return null;
  const who = card.resolution.name ?? card.resolution.by;
  const how = resolutionWord(card);
  return (
    <div className="mt-3 text-ui text-fg-muted" data-agent-card-resolution>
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
