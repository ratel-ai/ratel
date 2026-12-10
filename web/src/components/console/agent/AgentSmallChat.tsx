"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { ShieldQuestion, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { agentHref } from "@/lib/agents/paths";
import type { ApprovalDto } from "@/lib/agents/threads/dto";
import { callText } from "@/lib/views/home/card-buttons";
import type { SessionThread } from "./AgentAsks";
import { AgentComposer } from "./AgentComposer";
import { AgentChat } from "./AgentMessage";

/**
 * The small chat of the floating agent: the member's
 * interactive session on this page. It shows their message, the agent's steps folded into one
 * "Ran N tools" row, the answer, and a change that waits for their approval with Approve and
 * Deny. Enter in its composer goes on in the same thread. "Open full thread" is its one way to
 * the Agent page. It uses the cards' glass surface.
 */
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
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const messages = session?.messages ?? [];
  const pending = (session?.approvals ?? []).filter((approval) => approval.status === "pending");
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
      className="surface-glass pointer-events-auto flex max-h-[min(36rem,70vh)] w-full max-w-md flex-col gap-2 p-3"
    >
      <header className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-ui font-medium text-fg">{question}</h2>
        {session ? (
          <Link
            href={agentHref(projectId, session.threadId)}
            className={cn(buttonVariants({ size: "sm", variant: "secondary" }), "rounded-full")}
          >
            Open full thread
          </Link>
        ) : null}
        <Button variant="ghost" size="icon-sm" aria-label="Close the chat" onClick={onClose}>
          <X aria-hidden className="size-3.5" />
        </Button>
      </header>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto pr-1">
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
        {pending.map((approval) => (
          <InlineApproval key={approval.id} approval={approval} onDecide={onDecide} />
        ))}
      </div>
      <AgentComposer
        size="compact"
        empty={false}
        working={working}
        sending={sending}
        error={error}
        placeholder={working ? "Add to the work…" : "Ask a follow-up…"}
        onSend={onSend}
      />
    </section>
  );
}

/** A change that the agent waits on: what it runs, and Approve or Deny. */
function InlineApproval({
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
  return (
    <div
      data-agent-approval={approval.id}
      className="mt-3 flex flex-col gap-2 rounded-lg border border-line-strong bg-raised p-3"
    >
      <p className="flex items-center gap-2 text-ui font-medium text-fg">
        <ShieldQuestion aria-hidden className="size-4 shrink-0 text-accent-mark" />
        Approve: {label}?
      </p>
      {effect ? <p className="text-ui text-fg-muted">{effect}</p> : null}
      <dl
        className="grid max-h-32 grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 overflow-auto rounded bg-app p-2 text-xs"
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
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => decide("deny")}>
          Deny
        </Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => decide("approve")}>
          Approve
        </Button>
      </div>
    </div>
  );
}
