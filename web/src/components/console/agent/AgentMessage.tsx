"use client";

import { cn } from "@ratel/design-system/cn";
import { Spinner } from "@ratel/design-system/spinner";
import { ChevronRight, CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import type { MessageDto } from "@/lib/agents/threads/dto";
import { type ChatItem, chatItems, elapsedLabel } from "@/lib/views/agent-chat/turns";
import { AgentMarkdown } from "./AgentMarkdown";

/**
 * A thread as a quiet chat (plan decision agent-ui-quiet): a member's message is a bubble on the
 * right, with their name when it is another member; the agent's answer is plain text on the left,
 * after one folded row "Ran N tools" that opens to one line per call. A routine's or another
 * agent's message is a quiet note; a system message a warning. While the run works, one
 * Thinking row shows how long it has worked.
 */
export function AgentChat({
  messages,
  viewerId,
  working,
  failure,
}: {
  messages: readonly MessageDto[];
  viewerId: string;
  working: boolean;
  failure: string | null;
}) {
  const items = chatItems(messages);
  const since = messages.findLast((message) => message.author === "human")?.createdAt;
  return (
    <ol className="flex flex-col gap-5">
      {items.map((item) =>
        item.type === "turn" ? (
          <AgentTurn key={item.id} turn={item} />
        ) : (
          <PersonMessage key={item.message.id} message={item.message} viewerId={viewerId} />
        ),
      )}
      {working ? <Thinking since={since ?? null} /> : null}
      {failure ? <li className="text-ui text-warning">{failure}</li> : null}
    </ol>
  );
}

function PersonMessage({ message, viewerId }: { message: MessageDto; viewerId: string }) {
  const text = message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
  if (message.author === "human") {
    const other = message.authorId !== viewerId;
    return (
      <li className="flex flex-col items-end gap-1">
        {other ? (
          <span className="text-xs text-fg-subtle">{message.authorName ?? "A member"}</span>
        ) : null}
        <p className="max-w-[80%] rounded-2xl bg-selected px-4 py-2 text-ui whitespace-pre-wrap text-fg">
          {text}
        </p>
      </li>
    );
  }
  if (message.author === "system") {
    return <li className="text-ui whitespace-pre-wrap text-warning">{text}</li>;
  }
  const from =
    message.author === "routine"
      ? `Routine: ${message.authorName ?? "a routine"}`
      : (message.authorName ?? "Another agent");
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-line px-3 py-2">
      <span className="text-xs text-fg-subtle">{from}</span>
      <AgentMarkdown text={text} className="text-fg-muted" />
    </li>
  );
}

function AgentTurn({ turn }: { turn: Extract<ChatItem, { type: "turn" }> }) {
  const [open, setOpen] = useState(false);
  const { tools } = turn;
  return (
    <li className="flex flex-col gap-2">
      {tools ? (
        <div className="flex flex-col gap-1">
          <button
            type="button"
            onClick={() => setOpen((current) => !current)}
            aria-expanded={open}
            className="flex items-center gap-1.5 self-start rounded-md py-0.5 pr-2 text-ui text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
          >
            <ChevronRight
              aria-hidden
              className={cn(
                "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
            Ran {tools.count} {tools.count === 1 ? "tool" : "tools"}
            {tools.errors > 0 ? (
              <span className="flex items-center gap-1 text-danger">
                <CircleAlert className="size-3.5" aria-hidden />
                {tools.errors} {tools.errors === 1 ? "error" : "errors"}
              </span>
            ) : null}
          </button>
          {open && turn.notes.length > 0 ? (
            <div className="ml-5 flex flex-col gap-1 border-l border-line pl-3 text-xs text-fg-subtle italic">
              {turn.notes.map((note, position) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: notes are fixed once the turn is read.
                <p key={position}>{note}</p>
              ))}
            </div>
          ) : null}
          {open ? (
            <ul className="ml-5 flex flex-col gap-0.5 border-l border-line pl-3">
              {tools.calls.map((call) => (
                <li
                  key={call.id}
                  className="flex min-w-0 items-center gap-2 font-mono text-xs text-fg-muted"
                >
                  <span className="shrink-0 text-fg-subtle">{call.verb}</span>
                  <span className="shrink-0 text-fg">{call.name}</span>
                  {call.arg ? <span className="min-w-0 truncate">{call.arg}</span> : null}
                  {call.failed ? <span className="shrink-0 text-danger">Error</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {turn.text ? <AgentMarkdown text={turn.text} /> : null}
    </li>
  );
}

/** One row while the run works, with how long it has worked. */
function Thinking({ since }: { since: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = since ? now - new Date(since).getTime() : 0;
  return (
    <li className="flex items-center gap-2 text-ui text-fg-muted" aria-live="polite">
      <Spinner />
      Thinking
      {since ? <span className="text-fg-subtle">{elapsedLabel(elapsed)}</span> : null}
    </li>
  );
}
