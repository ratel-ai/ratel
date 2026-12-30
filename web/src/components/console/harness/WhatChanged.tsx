import { cn } from "@ratel/design-system/cn";
import { Section } from "@ratel/design-system/section";
import type { TextChanges } from "@/lib/views/harness/what-changed";

/** The main changes of the text. The switch of the full text has all of them. */
export function WhatChanged({ changes }: { changes: TextChanges }) {
  const { summary, items, more } = changes;
  return (
    <Section title="What changed" description={summary}>
      {items.length > 0 ? (
        <ul className="flex max-w-4xl flex-col gap-1.5 text-ui" data-changes="">
          {items.map(({ type, text }) => (
            <li key={`${type}:${text}`} className="flex min-w-0 gap-2.5">
              <span
                className={cn(
                  "w-14 shrink-0 font-medium",
                  type === "add" ? "text-success" : "text-danger",
                )}
              >
                {type === "add" ? "Added" : "Removed"}
              </span>
              <span
                className={cn(
                  "line-clamp-3 min-w-0 wrap-anywhere",
                  type === "add" ? "text-fg" : "text-fg-muted",
                )}
              >
                {text}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {more > 0 ? (
        <p className="text-xs text-fg-subtle">
          And {more} more. The full text below shows each change.
        </p>
      ) : null}
    </Section>
  );
}
