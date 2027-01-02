"use client";

import { cn } from "@ratel/design-system/cn";
import { Check, ChevronRight, CircleAlert, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { MessageDto } from "@/lib/agents/threads/dto";
import { refusalLine } from "@/lib/agents/threads/refused-ask";
import {
  type ChatItem,
  chatItems,
  elapsedLabel,
  type ToolLine,
} from "@/lib/views/agent-chat/turns";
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
  // The run leaves its failure as the last message too: it is said one time.
  const last = messages.at(-1);
  const said = last?.author === "system" ? textOf(last) : "";
  const told = failure !== null && said !== "" && failure.startsWith(said);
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
      {failure && !told ? <li className="text-ui text-warning">{failure}</li> : null}
    </ol>
  );
}

function PersonMessage({ message, viewerId }: { message: MessageDto; viewerId: string }) {
  const text = textOf(message);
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
    return (
      <li className="text-ui whitespace-pre-wrap text-warning">{refusalLine(message) ?? text}</li>
    );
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

function textOf(message: MessageDto): string {
  return message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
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
            <ul className="ml-5 flex flex-col border-l border-line pl-2">
              {tools.calls.map((call) => (
                <ToolRow key={call.id} call={call} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {turn.text ? <AgentMarkdown text={turn.text} /> : null}
    </li>
  );
}

/**
 * One call of the turn: its verb, its tool and its first argument on one line, which opens to what
 * it was asked and how it ended (the Tool element of AI Elements, in the console's tokens).
 */
function ToolRow({ call }: { call: ToolLine }) {
  const args = Object.entries(call.args);
  return (
    <li>
      <details className="group/tool">
        <summary className="flex min-w-0 cursor-pointer list-none items-center gap-2 rounded-md px-1.5 py-1 font-mono text-xs text-fg-muted outline-none hover:bg-selected/60 focus-visible:ring-2 focus-visible:ring-focus [&::-webkit-details-marker]:hidden">
          <ToolOutcome outcome={call.outcome} />
          <span className="shrink-0 text-fg-subtle">{call.verb}</span>
          <span className="shrink-0 text-fg">{call.name}</span>
          {call.arg ? <span className="min-w-0 truncate">{call.arg}</span> : null}
          <ChevronRight
            aria-hidden
            className="ml-auto size-3 shrink-0 text-fg-faint transition-transform duration-150 group-open/tool:rotate-90 motion-reduce:transition-none"
          />
        </summary>
        <div className="mt-1 mb-2 ml-6 flex flex-col gap-2 text-xs">
          {args.length > 0 ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-md bg-app p-2">
              {args.map(([key, value]) => (
                <div key={key} className="contents">
                  <dt className="text-fg-subtle">{key}</dt>
                  <dd className="min-w-0 font-mono break-all text-fg-muted">
                    {typeof value === "string" ? value : JSON.stringify(value)}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-fg-subtle">No arguments.</p>
          )}
          <p className={cn(call.failed ? "text-danger" : "text-fg-muted")}>
            {OUTCOME[call.outcome]}
            {call.summary ? <span className="text-fg-subtle">: {call.summary}</span> : null}
          </p>
        </div>
      </details>
    </li>
  );
}

const OUTCOME: Record<ToolLine["outcome"], string> = {
  ok: "Done",
  error: "Failed",
  refused: "Refused",
};

/** How a call ended, as a small mark: a tick, or a cross for a failure or a refusal. */
function ToolOutcome({ outcome }: { outcome: ToolLine["outcome"] }) {
  if (outcome === "ok")
    return <Check aria-label="Done" className="size-3.5 shrink-0 text-fg-subtle" />;
  return <X aria-label={OUTCOME[outcome]} className="size-3.5 shrink-0 text-danger" />;
}

/** One row while the run works, with how long it has worked: the word shimmers, nothing spins. */
function Thinking({ since }: { since: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = since ? now - new Date(since).getTime() : 0;
  return (
    <li className="flex items-center gap-2 text-ui" aria-live="polite">
      <span className="agent-shimmer">Thinking</span>
      {since ? <span className="text-fg-faint tabular-nums">{elapsedLabel(elapsed)}</span> : null}
    </li>
  );
}
