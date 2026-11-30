import { cn } from "@ratel/design-system/cn";
import { Check, CircleAlert, Hand, Search, Wrench } from "lucide-react";
import type { MessageDto } from "@/lib/agents/threads/dto";
import type { ToolCallPart } from "@/lib/agents/threads/types";

/** One message of a thread: its author, its text, its tool calls in compact form. */
export function AgentMessageView({ message, viewerId }: { message: MessageDto; viewerId: string }) {
  const human = message.author === "human";
  const author = human
    ? message.authorId === viewerId
      ? "You"
      : (message.authorName ?? "A member")
    : message.author === "agent"
      ? "Agent"
      : message.author === "routine"
        ? `Routine: ${message.authorName ?? "a routine"}`
        : message.author === "request"
          ? (message.authorName ?? "Another agent")
          : "System";
  const ack = message.parts.some((part) => part.type === "ack");
  return (
    <li className={cn("flex flex-col gap-1", human && "items-end")}>
      <span className="flex items-center gap-2 text-xs text-fg-subtle">
        <span className="font-medium text-fg-muted">{author}</span>
        <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString()}</time>
        {human && message.seen ? (
          <span className="flex items-center gap-0.5" title="The agent took this message">
            <Check className="size-3" aria-hidden />
            Seen
          </span>
        ) : null}
      </span>
      <div
        className={cn(
          "flex max-w-full flex-col gap-2",
          human && "rounded-lg bg-selected px-3 py-2",
          message.author === "system" && "text-warning",
          (message.author === "routine" || message.author === "request") &&
            "rounded-lg border border-border px-3 py-2 text-fg-muted",
          ack && "text-fg-subtle italic",
        )}
      >
        {message.parts.map((part, index) => {
          const key = `${message.id}-${index}`;
          if (part.type === "text") {
            return (
              <p key={key} className="whitespace-pre-wrap text-ui text-fg">
                {part.text}
              </p>
            );
          }
          if (part.type === "tool") return <ToolCall key={key} part={part} />;
          return null;
        })}
      </div>
    </li>
  );
}

const STATUS_ICON = { ok: Check, error: CircleAlert, refused: Hand } as const;

/** A tool call on one line: what ran, with which args, and how it went. */
function ToolCall({ part }: { part: ToolCallPart }) {
  const Icon = part.name === "search_capabilities" ? Search : Wrench;
  const Status = STATUS_ICON[part.status];
  const args = Object.entries(part.args)
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(", ");
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-md border border-line bg-raised px-2 py-1 font-mono text-xs text-fg-muted",
        part.status === "refused" && "border-warning/40",
        part.status === "error" && "border-danger/40",
      )}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="shrink-0 text-fg">{part.name}</span>
      {args ? <span className="min-w-0 truncate">{args}</span> : null}
      {part.summary ? (
        <span className="min-w-0 truncate text-fg-subtle">· {part.summary}</span>
      ) : null}
      <Status className="ml-auto size-3.5 shrink-0" aria-label={part.status} />
    </div>
  );
}
