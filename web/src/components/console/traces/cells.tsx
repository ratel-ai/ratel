"use client";

import { Badge, StatusDot } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { Tooltip } from "@ratel/design-system/tooltip";
import { ArrowRight } from "lucide-react";
import { formatRelativeTime, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import { visibleTools } from "@/lib/synthesis/traces/v2/runs";

/** Long enough that a cell will likely truncate it, so the full value gets a tooltip. */
const TRUNCATION_HINT = 56;

/** Relative in lists, absolute (UTC) in the tooltip (DESIGN.md, Time). */
export function RelativeTime({
  value,
  now,
  className,
}: {
  value: string;
  now: string;
  className?: string;
}) {
  return (
    <Tooltip content={formatTimestamp(value)}>
      <time
        dateTime={value}
        className={cn("whitespace-nowrap text-fg-muted tabular-nums", className)}
      >
        {formatRelativeTime(value, now)}
      </time>
    </Tooltip>
  );
}

/** One line that truncates; the full text shows in a tooltip when it may not fit. */
export function TruncatedText({ text, className }: { text: string; className?: string }) {
  const span = <span className={cn("block min-w-0 truncate", className)}>{text}</span>;
  return text.length > TRUNCATION_HINT ? (
    <Tooltip content={<span className="block max-w-96 whitespace-normal">{text}</span>}>
      {span}
    </Tooltip>
  ) : (
    span
  );
}

/**
 * A row's status (Gian): only an exception takes color. A completed row reads
 * as grey text with no dot; any other status keeps its dot and its word.
 */
export function QuietStatus({
  quiet,
  tone,
  label,
}: {
  quiet: boolean;
  tone: "success" | "danger" | "neutral" | "info" | "warning";
  label: string;
}) {
  if (quiet) {
    return (
      <span className="text-fg-subtle" data-status-quiet="">
        {label}
      </span>
    );
  }
  return <StatusDot tone={tone} label={label} />;
}

/**
 * Gian's `ConversationCell`: the first message, then an arrow and the last
 * message beside it when the conversation went on. Each half truncates in its
 * own room, so the first message reads in full when it is alone.
 */
export function ConversationCell({
  first,
  last,
  turns,
  empty,
}: {
  first: string | null;
  last: string | null;
  turns: number;
  empty: string;
}) {
  const followUp = turns > 1 && last !== null && last !== first ? last : null;
  return (
    <span className="flex min-w-0 items-center gap-2" data-conversation="">
      <TruncatedText
        text={first ?? empty}
        className={cn(first ? "font-medium text-fg" : "text-fg-subtle", followUp && "max-w-[55%]")}
      />
      {followUp ? (
        <>
          <ArrowRight aria-label="then" className="size-3.5 shrink-0 text-fg-subtle" />
          <TruncatedText text={followUp} className="min-w-0 flex-1 text-fg-muted" />
        </>
      ) : null}
    </span>
  );
}

/** Up to three tools as badges, then a count. */
export function ToolBadges({ tools, max = 3 }: { tools: readonly string[]; max?: number }) {
  const { shown, more } = visibleTools(tools, max);
  if (shown.length === 0) return <span className="sr-only">No tools</span>;
  return (
    <span className="flex min-w-0 items-center gap-1 overflow-hidden">
      {shown.map((tool) => (
        <Badge key={tool} className="max-w-32 min-w-0">
          <span className="truncate">{tool}</span>
        </Badge>
      ))}
      {more > 0 ? (
        <Tooltip content={tools.slice(max).join(", ")}>
          <span className="shrink-0 text-xs text-fg-subtle tabular-nums">+{more}</span>
        </Tooltip>
      ) : null}
    </span>
  );
}
