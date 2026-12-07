"use client";

import { Badge, type Tone } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Disclosure } from "@ratel/design-system/disclosure";
import { Input, Textarea } from "@ratel/design-system/input";
import { EmptyState } from "@ratel/design-system/states";
import { Bot, ChevronDown, Clock, Inbox, MessageSquare, Repeat, Reply, X } from "lucide-react";
import Link from "next/link";
import { type KeyboardEvent, useState } from "react";
import { evalHref, runHref } from "@/lib/views/evals/paths";
import { type CardBadgeTone, cardFace, operationLabel } from "@/lib/views/home/card-buttons";
import type { NeedsYouCard, NeedsYouVisual } from "@/lib/views/home/needs-you";
import { traceHref } from "@/lib/views/scorers/paths";

/**
 * The cards of Needs you as a stack: the open card on top, the
 * edges of up to two more behind it, each a little smaller and lower, and a count when more wait.
 * A click on a card behind, the arrow keys or a position mark brings a card forward; resolving
 * the top card brings the next one forward. A card shows where it comes from, its title, whether
 * it needs a decision, its visual in one panel, and the action row Dismiss, Not now, Reply and
 * one primary button (`cardFace`). Two sizes: `large` on the Overview, `compact` in the floating
 * agent. Without `onAct` (an MCP App view) the cards are read-only: no button but Reply.
 */

export type StackSize = "large" | "compact";

export type DeferChoice = {
  preset: "1h" | "tomorrow_9" | "next_monday_9" | "custom";
  until?: string;
};

export type CardActInput =
  | { action: "accept" | "ack" | "skip" }
  | { action: "reject"; feedback?: string }
  | { action: "defer"; defer: DeferChoice & { timeZone?: string } };

export type CardActResult = { ok: true; card: NeedsYouCard } | { ok: false; error: string };

const BADGE_TONE: Record<CardBadgeTone, Tone> = {
  decide: "warning",
  quiet: "neutral",
  progress: "info",
  danger: "danger",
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

/** Card edges drawn behind the top card. */
const EDGES_BEHIND = 2;
/** Position marks drawn at most; the count says the rest. */
const MAX_MARKS = 8;
/**
 * The card's surface: solid in the page (the Overview), glass where it floats over the page (the
 * floating agent).
 */
const CARD_SURFACE = {
  large: { card: "surface-card", inner: "surface-card-inner" },
  compact: { card: "surface-glass", inner: "surface-glass-inner" },
} as const;
/** How much lower each card behind sits, in px. */
const EDGE_STEP = { large: 12, compact: 8 } as const;

const TRIGGER_LABEL = { schedule: "on its schedule", manual: "run by hand", event: "on an event" };
/** Evidence lines shown before Show more. */
const EVIDENCE_SHOWN = 4;
/** Past this many characters a summary or a why folds to three lines. */
const CLAMP_CHARS = 220;

export function NeedsYouCards({
  projectId,
  cards,
  onAct,
  footer,
  size = "large",
}: {
  projectId: string;
  cards: readonly NeedsYouCard[];
  /** Absent: the cards are read-only. */
  onAct?: (cardId: string, input: CardActInput) => Promise<CardActResult>;
  footer?: React.ReactNode;
  size?: StackSize;
}) {
  const [index, setIndex] = useState(0);
  if (cards.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-widget-empty="needs_you">
        <EmptyState
          icon={Inbox}
          title="Nothing needs you"
          description="The agent puts its proposals and findings here. Ask it for one below."
          className="py-8"
        />
        {footer}
      </div>
    );
  }
  const count = cards.length;
  // A resolved card leaves the list, so the same place now holds the next one.
  const at = index % count;
  const open = cards[at] as NeedsYouCard;
  const behind = Array.from({ length: Math.min(EDGES_BEHIND, count - 1) }, (_, step) => {
    const position = (at + step + 1) % count;
    return { step: step + 1, position, card: cards[position] as NeedsYouCard };
  });
  const more = count - 1 - behind.length;
  const go = (position: number) => setIndex(((position % count) + count) % count);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable=true]")) return;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") go(at + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") go(at - 1);
    else return;
    event.preventDefault();
  };
  const stepPx = EDGE_STEP[size];
  return (
    <section
      className="flex min-h-0 flex-1 flex-col gap-2 outline-none"
      aria-label="Needs you"
      aria-roledescription="card stack"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the stack takes the arrow keys.
      tabIndex={0}
      onKeyDown={onKeyDown}
      data-card-stack={size}
    >
      <div className="relative isolate" style={{ marginBottom: behind.length * stepPx }}>
        {behind.map(({ step, position, card }) => (
          <button
            key={card.id}
            type="button"
            onClick={() => go(position)}
            aria-label={`Show the card ${card.title}`}
            className={cn(
              CARD_SURFACE[size].card,
              "absolute inset-0 origin-bottom transition-transform duration-200 ease-enter hover:brightness-110 motion-reduce:transition-none",
            )}
            style={{
              zIndex: -step,
              transform: `translateY(${step * stepPx}px) scale(${1 - step * 0.05})`,
              opacity: 1 - step * 0.3,
            }}
          />
        ))}
        <div key={open.id} className="card-stack-enter relative">
          <CardItem projectId={projectId} card={open} onAct={onAct} size={size} />
        </div>
      </div>
      {count > 1 ? (
        <div className="flex items-center justify-center gap-2">
          <ol className="flex items-center gap-1.5" aria-label="Cards">
            {cards.slice(0, MAX_MARKS).map((card, position) => (
              <li key={card.id}>
                <button
                  type="button"
                  onClick={() => go(position)}
                  aria-label={`Card ${position + 1} of ${count}: ${card.title}`}
                  aria-current={position === at ? "true" : undefined}
                  className={cn(
                    "block size-1.5 rounded-full bg-fg-faint outline-none transition-[width,background-color] duration-200 hover:bg-fg-muted focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transition-none",
                    position === at && "w-4 bg-fg",
                  )}
                />
              </li>
            ))}
          </ol>
          {more > 0 ? <span className="text-xs text-fg-subtle">+{more} more</span> : null}
        </div>
      ) : null}
      {footer}
    </section>
  );
}

function CardItem({
  projectId,
  card,
  onAct,
  size,
}: {
  projectId: string;
  card: NeedsYouCard;
  onAct?: (cardId: string, input: CardActInput) => Promise<CardActResult>;
  size: StackSize;
}) {
  const [panel, setPanel] = useState<"reject" | "defer" | null>(null);
  const [feedback, setFeedback] = useState("");
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const face = cardFace(onAct ? card : { ...card, actions: [] });
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  async function act(input: CardActInput) {
    if (!onAct) return;
    setBusy(true);
    setError(null);
    const result = await onAct(card.id, input);
    setBusy(false);
    if (!result.ok) setError(result.error);
    else setPanel(null);
  }

  const defer = (preset: DeferChoice["preset"], until?: string) =>
    act({ action: "defer", defer: { preset, ...(until ? { until } : {}), timeZone } });

  return (
    <article
      className={cn(
        CARD_SURFACE[size].card,
        "flex flex-col",
        size === "large" ? "gap-3 p-5" : "gap-2 p-3",
      )}
      data-card={card.id}
      data-card-status={card.status}
    >
      <OriginLine card={card} />
      <h3 className={cn("font-semibold text-fg", size === "large" ? "text-lg" : "text-sm")}>
        {card.title}
      </h3>
      <div className="flex flex-col items-start gap-1.5">
        <Badge tone={BADGE_TONE[face.badge.tone]}>{face.badge.label}</Badge>
        <Clamped text={card.summary} className="max-w-3xl text-ui text-fg" />
      </div>
      {card.why && size === "large" ? (
        <Clamped text={card.why} className="max-w-3xl text-ui text-fg-muted" />
      ) : null}
      <VisualPanel
        projectId={projectId}
        card={card}
        inner={CARD_SURFACE[size].inner}
        wide={size === "large"}
      />
      <Resolution card={card} />
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
      {panel === "reject" ? (
        <div className="flex flex-col gap-2">
          <Textarea
            aria-label="Why dismiss it"
            placeholder="Why not? The agent learns from it."
            value={feedback}
            maxLength={2000}
            autoFocus
            onChange={(event) => setFeedback(event.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={busy}
              onClick={() =>
                act({ action: "reject", ...(feedback.trim() ? { feedback: feedback.trim() } : {}) })
              }
            >
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}
      {panel === "defer" ? (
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
          <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setPanel(null)}>
            Cancel
          </Button>
        </fieldset>
      ) : null}
      <footer className="flex flex-wrap items-center justify-end gap-2">
        {face.dismiss ? (
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full"
            disabled={busy}
            onClick={() =>
              face.dismiss?.asksFeedback ? setPanel("reject") : act({ action: "skip" })
            }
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
              aria-expanded={panel === "defer"}
              className="-ml-px rounded-l-none rounded-r-full"
              disabled={busy}
              onClick={() => setPanel(panel === "defer" ? null : "defer")}
            >
              <ChevronDown aria-hidden className="size-3.5" />
            </Button>
          </span>
        ) : null}
        <Link href={card.threadHref} className={cn(buttonVariants({ size: "sm" }), "rounded-full")}>
          <Reply aria-hidden /> Reply
        </Link>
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
 * Where the card comes from, and when, as one quiet line above the title: the member's question,
 * the routine and its trigger, or the agent itself. The title is what the card asks, so it leads.
 */
function OriginLine({ card }: { card: NeedsYouCard }) {
  const origin = card.origin;
  const at = origin?.at ?? card.createdAt;
  const { Icon, text } = originText(origin);
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-subtle">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate" title={text}>
        {text}
      </span>
      <span aria-hidden>·</span>
      <time dateTime={at} className="shrink-0">
        {formatWhen(at)}
      </time>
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

/** A text the model wrote: past `CLAMP_CHARS`, three lines and a Show more. */
function Clamped({ text, className }: { text: string; className: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > CLAMP_CHARS;
  return (
    <div className="flex flex-col items-start gap-0.5">
      <p className={cn(className, long && !open && "line-clamp-3")}>{text}</p>
      {long ? (
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          className="text-xs text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        >
          {open ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}

/** The evidence, the visuals and a proposal's change, in one panel. */
function VisualPanel({
  projectId,
  card,
  inner,
  wide,
}: {
  projectId: string;
  card: NeedsYouCard;
  /** The inner panel's surface class, matching the card's. */
  inner: string;
  /** The large card: the evidence takes two columns on a wide screen. */
  wide: boolean;
}) {
  const [allEvidence, setAllEvidence] = useState(false);
  if (card.evidence.length === 0 && !card.visual && !card.action) return null;
  const hidden = allEvidence ? 0 : Math.max(0, card.evidence.length - EVIDENCE_SHOWN);
  const evidence = hidden > 0 ? card.evidence.slice(0, EVIDENCE_SHOWN) : card.evidence;
  return (
    <div className={cn(inner, "flex flex-col gap-2 p-3")}>
      {card.evidence.length > 0 ? (
        <ul
          className={cn("grid gap-x-8 gap-y-0.5 text-ui text-fg-muted", wide && "lg:grid-cols-2")}
        >
          {evidence.map((item) => (
            <li key={JSON.stringify(item)}>
              {item.label}
              {item.value ? <span className="font-medium text-fg">: {item.value}</span> : null}
              {item.traceIds?.map((traceId) => (
                <Link
                  key={traceId}
                  href={traceHref(projectId, traceId)}
                  className="ml-2 text-accent-mark hover:underline"
                >
                  {traceId.slice(0, 8)}
                </Link>
              ))}
            </li>
          ))}
          {hidden > 0 ? (
            <li>
              <button
                type="button"
                onClick={() => setAllEvidence(true)}
                className="text-xs text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
              >
                Show {hidden} more
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      {card.visual ? (
        <ul className="flex flex-wrap gap-2 text-ui">
          {card.visual.map((visual) => (
            <li key={JSON.stringify(visual)}>
              <VisualRef projectId={projectId} visual={visual} />
            </li>
          ))}
        </ul>
      ) : null}
      {card.action ? (
        <Disclosure title="What will change" hint={operationLabel(card.action.operationId)}>
          <ActionDiff action={card.action} />
        </Disclosure>
      ) : null}
    </div>
  );
}

/** A proposal's operation call as a diff: what it adds. */
function ActionDiff({ action }: { action: NonNullable<NeedsYouCard["action"]> }) {
  const lines = Object.entries(action.params).map(
    ([key, value]) => `+ ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
  );
  return (
    <figure
      className="rounded-md border border-line bg-raised font-mono text-xs"
      aria-label="The change"
    >
      <p className="flex items-baseline justify-between gap-2 border-b border-line px-2 py-1 text-fg-muted">
        <span className="font-sans text-ui text-fg">{operationLabel(action.operationId)}</span>
        <span>{action.operationId}</span>
      </p>
      <pre className="overflow-x-auto px-2 py-1 text-success">
        {lines.join("\n") || "(no params)"}
      </pre>
    </figure>
  );
}

function VisualRef({ projectId, visual }: { projectId: string; visual: NeedsYouVisual }) {
  const chip = buttonVariants({ variant: "outline", size: "sm" });
  switch (visual.type) {
    case "traces":
      return (
        <span className="flex flex-wrap gap-1">
          {visual.traceIds.map((traceId) => (
            <Link key={traceId} href={traceHref(projectId, traceId)} className={chip}>
              Trace {traceId.slice(0, 8)}
            </Link>
          ))}
        </span>
      );
    case "eval":
      return (
        <Link
          href={
            visual.runId
              ? runHref(projectId, visual.evalId, visual.runId)
              : evalHref(projectId, visual.evalId)
          }
          className={chip}
        >
          Eval result
        </Link>
      );
    case "widget": {
      const title = typeof visual.definition.title === "string" ? visual.definition.title : "Chart";
      return <span className={chip}>Chart: {title}</span>;
    }
  }
}

/** Who resolved the card, how and when; or its failure. */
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
