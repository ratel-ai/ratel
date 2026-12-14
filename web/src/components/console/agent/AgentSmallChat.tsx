"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { ArrowUpRight, Check, ChevronDown, Plus, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { agentHref } from "@/lib/agents/paths";
import type { ApprovalDto } from "@/lib/agents/threads/dto";
import { currentApprovals } from "@/lib/views/agent-chat/turns";
import { callText } from "@/lib/views/home/card-buttons";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import type { SessionThread } from "./AgentAsks";
import {
  AgentCard,
  type CardActInput,
  type CardActResult,
  type CardDismissAction,
} from "./AgentCard";
import { AgentComposer, useModKey } from "./AgentComposer";
import { AgentChat } from "./AgentMessage";

/**
 * The small chat of the floating agent: the member's
 * interactive session on this page. It shows their message, the agent's steps folded into one
 * "Ran N tools" row, the answer, and a change that waits for their approval with Approve and
 * Deny, and with the setup the cards it proposed, to accept here. Enter in its composer goes on in the same thread. A small header says the work is on this
 * page; its "Open thread" link is the one way to the Agent page, and Hide closes it while the work goes on. It uses the cards' glass surface.
 */
const NO_CARDS: readonly NeedsYouCard[] = [];

export function AgentSmallChat({
  projectId,
  session,
  question,
  working,
  sending,
  error,
  onSend,
  onDecide,
  onClose,
  onNew,
  background = false,
  cards = NO_CARDS,
  onAct,
  onDismiss,
}: {
  projectId: string;
  /** The thread as last read; null before the first read. */
  session: SessionThread | null;
  question: string;
  working: boolean;
  sending: boolean;
  error: string | null;
  onSend(text: string): Promise<boolean>;
  onDecide(approvalId: string, decision: "approve" | "deny"): Promise<string | null>;
  onClose(): void;
  /** Leaves this session, which goes on, for a new ask in the box. */
  onNew?(): void;
  /**
   * Background work to look at: while it works its answer comes as a card, so there is nothing to
   * add; once it is done a follow-up goes on here, as a session.
   */
  background?: boolean;
  /** The cards this chat proposed that still wait: the member accepts them here, or in the pile. */
  cards?: readonly NeedsYouCard[];
  onAct?: (cardId: string, input: CardActInput) => Promise<CardActResult>;
  onDismiss?: (card: NeedsYouCard, action: CardDismissAction) => void;
}) {
  const mod = useModKey();
  const newKey = mod ? `${mod === "⌘" ? "⌘⇧" : "Ctrl+Shift+"}O` : null;
  const scroller = useRef<HTMLDivElement>(null);
  const messages = session?.messages ?? [];
  const pending = (session?.approvals ?? []).filter((approval) => approval.status === "pending");
  const shown = currentApprovals(session?.approvals ?? [], messages);
  const viewerId = messages.find((message) => message.author === "human")?.authorId ?? "";
  // The newest step in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on each new message or approval.
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages.length, pending.length]);

  return (
    <section
      aria-label="Work with the agent"
      data-agent-small-chat=""
      // It grows out of the pill, as the text box does.
      className="pill-grow surface-glass pointer-events-auto flex max-h-[min(36rem,70vh)] w-full max-w-md flex-col gap-2"
    >
      {/* The question is the first bubble: the header only says where the work happens. */}
      <header className="flex items-center gap-0.5 pl-3">
        <h2 className="sr-only">{question}</h2>
        <p className="flex min-w-0 flex-1 items-center gap-2 text-xs text-fg-muted" aria-hidden>
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              working ? "animate-pulse bg-accent-mark" : "bg-fg-subtle",
            )}
          />
          <span className="truncate">
            {background
              ? working
                ? "Working in the background"
                : "Done in the background"
              : working
                ? "Working on this page"
                : "On this page"}
          </span>
        </p>
        {onNew ? (
          <Button
            variant="ghost"
            size="sm"
            title={working ? "Ask something new · this work goes on" : "Ask something new"}
            className="h-7 gap-1 px-2 text-xs text-fg-muted"
            onClick={onNew}
          >
            <Plus aria-hidden className="size-3.5" />
            New
            {/* Shown once the page knows the platform. */}
            {newKey ? <Kbd className="ml-0.5">{newKey}</Kbd> : null}
          </Button>
        ) : null}
        {session ? (
          // Words, and an arrow that leaves: it goes to the Agent page.
          <Link
            href={agentHref(projectId, session.threadId)}
            title="Open this conversation on the Agent page"
            className={cn(
              buttonVariants({ size: "sm", variant: "ghost" }),
              "h-7 gap-1 px-2 text-xs text-fg-muted",
            )}
          >
            Open thread
            <ArrowUpRight aria-hidden className="size-3.5" />
          </Link>
        ) : null}
        {/* It hides the chat and stops nothing: the work goes on, and the pill shows it. */}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={working ? "Hide the chat, the work goes on" : "Hide the chat"}
          title={working ? "Hide · the work goes on" : "Hide"}
          className="text-fg-muted"
          onClick={onClose}
        >
          <ChevronDown aria-hidden className="size-4" />
        </Button>
      </header>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-3 py-1">
        {messages.length > 0 ? (
          <AgentChat
            messages={messages}
            viewerId={viewerId}
            working={working && pending.length === 0}
            failure={working ? null : (session?.failure ?? null)}
          />
        ) : (
          <p className="text-ui text-fg-muted">Starting…</p>
        )}
        {shown.map((approval) => (
          <InlineApproval key={approval.id} approval={approval} onDecide={onDecide} />
        ))}
        {cards.length > 0 ? (
          <ul aria-label="Proposed in this chat" className="mt-2 flex flex-col gap-2">
            {cards.map((card) => (
              <li key={card.id} data-entity={`card:${card.id}`}>
                <AgentCard
                  projectId={projectId}
                  card={card}
                  size="compact"
                  onAct={onAct}
                  onDismiss={onDismiss}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {background && working ? (
        <p className="px-3 pb-3 text-xs text-fg-muted">
          Its answer comes as a card. You can follow up once it is done.
        </p>
      ) : (
        <AgentComposer
          size="compact"
          empty={false}
          working={working}
          sending={sending}
          error={error}
          placeholder={working ? "Add to the work…" : "Ask a follow-up…"}
          onSend={onSend}
        />
      )}
    </section>
  );
}

/** A change that the agent waits on: what it runs, and Approve or Deny. */
export function InlineApproval({
  approval,
  onDecide,
}: {
  approval: ApprovalDto;
  onDecide(approvalId: string, decision: "approve" | "deny"): Promise<string | null>;
}) {
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const { label, effect } = callText(approval);
  const decide = async (decision: "approve" | "deny") => {
    setBusy(true);
    setRefused(await onDecide(approval.id, decision));
    setBusy(false);
  };
  // Once decided, the request stays where it was asked, as one line that says how it ended.
  if (approval.status !== "pending") {
    const by = approval.decidedName ? ` by ${approval.decidedName}` : "";
    const line: Record<Exclude<ApprovalDto["status"], "pending">, string> = {
      applying: `Approved${by}, running`,
      approved: `Approved${by}`,
      failed: `Approved${by}, but it failed${approval.error ? `: ${approval.error}` : ""}`,
      denied: `Denied${by}`,
      expired: "Expired: nobody answered in time",
    };
    const bad = approval.status === "failed" || approval.status === "denied";
    return (
      <p
        data-agent-approval={approval.id}
        data-status={approval.status}
        className="mt-3 flex min-w-0 items-center gap-2 text-xs text-fg-muted"
      >
        {approval.status === "approved" ? (
          <Check aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
        ) : bad ? (
          <X aria-hidden className="size-3.5 shrink-0 text-danger" />
        ) : null}
        <span className="shrink-0 text-fg">{label}</span>
        <span className={cn("min-w-0 truncate", approval.status === "applying" && "agent-shimmer")}>
          {line[approval.status]}
        </span>
      </p>
    );
  }
  return (
    <div
      data-agent-approval={approval.id}
      data-status="pending"
      className="mt-3 flex flex-col gap-3 rounded-lg border border-line-strong bg-raised p-3"
    >
      <p className="text-ui text-fg">
        The agent wants to <span className="font-medium">{lowerFirst(label)}</span>.
      </p>
      {effect ? <p className="text-ui text-fg-muted">{effect}</p> : null}
      <dl
        className="grid max-h-32 grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 overflow-auto rounded-md bg-app p-2 text-xs"
        title={approval.operationId}
      >
        {Object.entries(approval.params).map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-fg-subtle">{key}</dt>
            <dd className="min-w-0 truncate font-mono text-fg-muted">
              {typeof value === "string" ? value : JSON.stringify(value)}
            </dd>
          </div>
        ))}
      </dl>
      {refused ? (
        <p role="alert" className="text-xs text-danger">
          {refused}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide("deny")}>
          Deny
        </Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => decide("approve")}>
          Approve
        </Button>
      </div>
    </div>
  );
}

/** Only the first letter: the rest can hold an attribute key, whose case counts. */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
