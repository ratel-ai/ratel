"use client";

import { Badge } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { Spinner } from "@ratel/design-system/spinner";
import { type ReactNode, useEffect, useState } from "react";
import { elapsedLabel } from "@/lib/views/agent-chat/turns";

/** The lanes of the Playground: each runs the same messages with its own version and params. */
export const LANES = [
  { letter: "A", tone: "accent" },
  { letter: "B", tone: "info" },
] as const;

export type LaneIndex = 0 | 1;

/** The letter of a lane, in its color: the mark that ties a reply to its settings. */
export function LaneMark({ lane, className }: { lane: LaneIndex; className?: string }) {
  const { letter, tone } = LANES[lane];
  return (
    <Badge tone={tone} className={cn("font-mono", className)}>
      {letter}
    </Badge>
  );
}

/** What the member sent: one bubble on the right, once for all the lanes. */
export function UserMessage({ children }: { children: ReactNode }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[80%] rounded-2xl bg-selected px-4 py-2 text-ui whitespace-pre-wrap break-words text-fg">
        {children}
      </p>
    </div>
  );
}

/** One row while a run is queued or works, with how long it has waited. */
export function RunningRow({ since, queued }: { since: string; queued: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <p className="flex items-center gap-2 text-ui text-fg-muted" aria-live="polite">
      <Spinner />
      {queued ? "Starting an instance" : "Running"}
      <span className="text-fg-subtle">{elapsedLabel(now - new Date(since).getTime())}</span>
    </p>
  );
}

/** A quiet fact of a reply: a label and a mono value. */
export function Fact({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex gap-1">
      <span className="text-fg-subtle">{label}</span>
      <span className="font-mono text-fg-muted">{value}</span>
    </span>
  );
}

export function formatSeconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function formatUsd(usd: number): string {
  return `$${Math.abs(usd) < 1 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

/** A value as one line of text: a string as it is, anything else as JSON. */
export function show(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? null);
}

/** The text of an input, for a list or a bubble: its message when it has one. */
export function preview(input: unknown): string {
  if (typeof input === "string") return input;
  if (input && typeof input === "object") {
    const record = input as Record<string, unknown>;
    for (const field of ["message", "prompt", "query", "question", "input", "text", "value"]) {
      if (typeof record[field] === "string") return record[field] as string;
    }
  }
  return JSON.stringify(input ?? null);
}
