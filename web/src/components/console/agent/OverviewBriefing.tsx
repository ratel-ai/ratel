"use client";

import { cn } from "@ratel/design-system/cn";
import { Check, CircleAlert, Eye, X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { RecentWorkRow } from "@/lib/agents/cards/recent-work";
import { relativeTimeLabel } from "@/lib/views/intents/adaptive-view";

/**
 * The agent's briefing at the top of the Overview's conversation: one sentence on the window's
 * runs (`overviewBriefing`). And under the cards, what the agent's cards came to lately
 * (`recentWork`).
 */

const ROW =
  "group flex min-w-0 items-start gap-3 rounded-lg px-2 py-1.5 outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus";

export function OverviewBriefing({
  briefing,
  className,
}: {
  briefing: string;
  className?: string;
}) {
  return <p className={cn("text-base text-pretty text-fg", className)}>{briefing}</p>;
}

const CAME_ICON: Record<RecentWorkRow["came"], ReactNode> = {
  applied: <Check aria-hidden className="size-3.5 text-success" />,
  failed: <CircleAlert aria-hidden className="size-3.5 text-danger" />,
  dismissed: <X aria-hidden className="size-3.5 text-fg-subtle" />,
  read: <Eye aria-hidden className="size-3.5 text-fg-subtle" />,
};

export function RecentWork({
  rows,
  className,
}: {
  rows: readonly RecentWorkRow[];
  className?: string;
}) {
  if (rows.length === 0) return null;
  const now = new Date();
  return (
    <section aria-label="Done lately" className={cn("flex flex-col gap-1", className)}>
      <h3 className="text-xs text-fg-subtle">Done lately</h3>
      <ul className="-mx-2 flex flex-col">
        {rows.map((row) => (
          <li key={row.id}>
            <Link href={row.href} className={ROW}>
              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                {CAME_ICON[row.came]}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-ui text-fg">{row.title}</span>
                <span className="truncate text-xs text-fg-muted">{row.done}</span>
              </span>
              <time
                dateTime={row.at}
                className="mt-0.5 shrink-0 text-xs text-fg-subtle tabular-nums"
                suppressHydrationWarning
              >
                {relativeTimeLabel(new Date(row.at), now)}
              </time>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
