"use client";

import { cn } from "@ratel/design-system/cn";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import type { RecapPart } from "@/lib/views/home/agent-recap";

/**
 * The recap of the Overview's agent (`agentRecap`): one line, each part a mark, its number and
 * its words. What waits has the accent's dot, what runs a turning ring, what is done a check.
 */
export function AgentRecap({
  parts,
  className,
}: {
  parts: readonly RecapPart[];
  className?: string;
}) {
  if (parts.length === 0) return null;
  return (
    <p
      className={cn("flex flex-wrap items-center gap-x-5 gap-y-1 text-ui", className)}
      data-agent-recap=""
    >
      {parts.map((part) => (
        <span key={part.kind} className="inline-flex items-center gap-2">
          {MARK[part.kind]}
          <span className="font-medium text-fg tabular-nums">{part.count}</span>
          <span className="-ml-1 text-fg-muted">{part.label}</span>
        </span>
      ))}
    </p>
  );
}

const MARK: Record<RecapPart["kind"], ReactNode> = {
  waiting: (
    <span aria-hidden className="flex size-3.5 items-center justify-center">
      <span className="size-1.5 rounded-full bg-accent-mark" />
    </span>
  ),
  working: (
    <span
      aria-hidden
      className="size-3 animate-spin rounded-full border-[1.5px] border-line border-t-accent motion-reduce:animate-none"
    />
  ),
  done: <Check aria-hidden className="size-3.5 text-success" />,
};
