"use client";

import { Badge, type Tone } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { Input, Textarea } from "@ratel/design-system/input";
import { EmptyState } from "@ratel/design-system/states";
import { Inbox, MessageSquare } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { evalHref, runHref } from "@/lib/views/evals/paths";
import type {
  NeedsYouAction,
  NeedsYouCard,
  NeedsYouSeverity,
  NeedsYouVisual,
} from "@/lib/views/home/needs-you";
import { traceHref } from "@/lib/views/scorers/paths";

/**
 * The cards of Needs you (spec 8.1): title, summary, severity, evidence, the visual, a proposal's
 * operation call as a diff, who resolved it, how and when, the buttons that apply to its kind and
 * state, and "Talk to the agent", which opens the card's thread. Without `onAct` (an MCP App view)
 * it draws the cards and the thread link only.
 */

export type DeferChoice = {
  preset: "1h" | "tomorrow_9" | "next_monday_9" | "custom";
  until?: string;
};

export type CardActInput =
  | { action: "accept" | "ack" | "skip" }
  | { action: "reject"; feedback?: string }
  | { action: "defer"; defer: DeferChoice & { timeZone?: string } };

export type CardActResult = { ok: true; card: NeedsYouCard } | { ok: false; error: string };

const SEVERITY_TONE: Record<NeedsYouSeverity, Tone> = {
  critical: "danger",
  high: "danger",
  medium: "warning",
  low: "info",
  info: "neutral",
};

const SURFACE: Record<"ui" | "slack" | "mcp", string> = {
  ui: "in the console",
  slack: "in Slack",
  mcp: "through MCP",
};

const DEFER_CHOICES: Array<{ preset: DeferChoice["preset"]; label: string }> = [
  { preset: "1h", label: "1 hour" },
  { preset: "tomorrow_9", label: "Tomorrow 09:00" },
  { preset: "next_monday_9", label: "Next Monday 09:00" },
  { preset: "custom", label: "Pick a time" },
];

export function NeedsYouCards({
  projectId,
  cards,
  onAct,
  notice,
  footer,
}: {
  projectId: string;
  cards: readonly NeedsYouCard[];
  /** Absent: the cards are read-only. */
  onAct?: (cardId: string, input: CardActInput) => Promise<CardActResult>;
  /** Above the cards: the agent's limit state. */
  notice?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  if (cards.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-widget-empty="needs_you">
        {notice}
        <EmptyState
          icon={Inbox}
          title="Nothing needs you"
          description="The agent puts its proposals and findings here. Ask it for one in the Agent tab."
          className="py-8"
        />
        {footer}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {notice}
      <ul className="min-h-0 flex-1 divide-y divide-line overflow-auto" aria-label="Needs you">
        {cards.map((card) => (
          <li key={card.id}>
            <CardItem projectId={projectId} card={card} onAct={onAct} />
          </li>
        ))}
      </ul>
      {footer}
    </div>
  );
}

function CardItem({
  projectId,
  card,
  onAct,
}: {
  projectId: string;
  card: NeedsYouCard;
  onAct?: (cardId: string, input: CardActInput) => Promise<CardActResult>;
}) {
  const [panel, setPanel] = useState<"reject" | "defer" | null>(null);
  const [feedback, setFeedback] = useState("");
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(input: CardActInput) {
    if (!onAct) return;
    setBusy(true);
    setError(null);
    const result = await onAct(card.id, input);
    setBusy(false);
    if (!result.ok) setError(result.error);
    else setPanel(null);
  }

  const can = (action: NeedsYouAction) => onAct !== undefined && card.actions.includes(action);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <article
      className="flex flex-col gap-2 px-3 py-3"
      data-card={card.id}
      data-card-status={card.status}
    >
      <header className="flex flex-wrap items-center gap-2">
        <Badge tone={SEVERITY_TONE[card.severity]}>{card.severity}</Badge>
        <Badge>{card.kind === "proposal" ? "Proposal" : "Notification"}</Badge>
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{card.title}</h3>
      </header>
      <p className="text-ui text-fg">{card.summary}</p>
      {card.why ? <p className="text-ui text-fg-muted">{card.why}</p> : null}
      {card.evidence.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-ui text-fg-muted">
          {card.evidence.map((item) => (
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
        </ul>
      ) : null}
      {card.visual ? <Visuals projectId={projectId} visuals={card.visual} /> : null}
      {card.action ? <ActionDiff action={card.action} /> : null}
      <Resolution card={card} />
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
      {panel === "reject" ? (
        <div className="flex flex-col gap-2">
          <Textarea
            aria-label="Why reject it"
            placeholder="Why? The agent learns from it."
            value={feedback}
            maxLength={2000}
            onChange={(event) => setFeedback(event.target.value)}
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() =>
                act({ action: "reject", ...(feedback.trim() ? { feedback: feedback.trim() } : {}) })
              }
            >
              Reject
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {panel === "defer" ? (
        <fieldset className="flex flex-wrap items-center gap-2" aria-label="Defer until">
          {DEFER_CHOICES.filter(({ preset }) => preset !== "custom").map(({ preset, label }) => (
            <Button
              key={preset}
              size="sm"
              disabled={busy}
              onClick={() => act({ action: "defer", defer: { preset, timeZone } })}
            >
              {label}
            </Button>
          ))}
          <Input
            type="datetime-local"
            aria-label="Defer until a time"
            className="h-7 w-auto"
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
          />
          <Button
            size="sm"
            disabled={busy || !custom}
            onClick={() =>
              act({
                action: "defer",
                defer: { preset: "custom", until: new Date(custom).toISOString(), timeZone },
              })
            }
          >
            Defer
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
            Cancel
          </Button>
        </fieldset>
      ) : null}
      <footer className="flex flex-wrap items-center gap-2">
        {can("accept") ? (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => act({ action: "accept" })}
          >
            {busy ? "Applying…" : "Accept"}
          </Button>
        ) : null}
        {can("reject") ? (
          <Button size="sm" disabled={busy} onClick={() => setPanel("reject")}>
            Reject
          </Button>
        ) : null}
        {can("ack") ? (
          <Button size="sm" disabled={busy} onClick={() => act({ action: "ack" })}>
            Ack
          </Button>
        ) : null}
        {can("skip") ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => act({ action: "skip" })}>
            Skip
          </Button>
        ) : null}
        {can("defer") ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPanel("defer")}>
            Defer
          </Button>
        ) : null}
        <Link href={card.threadHref} className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <MessageSquare aria-hidden /> Talk to the agent
        </Link>
      </footer>
    </article>
  );
}

/** A proposal's operation call as a diff: what it adds. */
function ActionDiff({ action }: { action: NonNullable<NeedsYouCard["action"]> }) {
  const lines = Object.entries(action.params).map(
    ([key, value]) => `+ ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
  );
  return (
    <figure
      className="rounded-md border border-line bg-app font-mono text-xs"
      aria-label="The change"
    >
      <p className="border-b border-line px-2 py-1 text-fg-muted">{action.operationId}</p>
      <pre className="overflow-x-auto px-2 py-1 text-success">
        {lines.join("\n") || "(no params)"}
      </pre>
    </figure>
  );
}

function Visuals({
  projectId,
  visuals,
}: {
  projectId: string;
  visuals: readonly NeedsYouVisual[];
}) {
  return (
    <ul className="flex flex-wrap gap-2 text-ui">
      {visuals.map((visual) => (
        <li key={JSON.stringify(visual)}>
          <VisualRef projectId={projectId} visual={visual} />
        </li>
      ))}
    </ul>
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

/** Who resolved the card, how and when; or its progress and failure. */
function Resolution({ card }: { card: NeedsYouCard }) {
  if (card.status === "applying") return <p className="text-ui text-fg-muted">Applying…</p>;
  if (!card.resolution) return null;
  const who = card.resolution.name ?? card.resolution.by;
  const when = new Date(card.resolution.at).toLocaleString();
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
        on {when}.
      </p>
      {card.feedback ? <p>Feedback: {card.feedback}</p> : null}
      {card.failure ? <p className="text-danger">{card.failure}</p> : null}
    </div>
  );
}
