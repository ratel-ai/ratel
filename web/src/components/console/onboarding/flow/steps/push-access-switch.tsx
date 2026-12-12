"use client";

import { cn } from "@ratel/design-system/cn";
import { useId } from "react";

/**
 * Whether the key of the traces prompt's connect code may also push sandboxes: one key for the
 * traces and, later, the sandbox. Off by default: a key that only sends traces is publishable.
 */
export function PushAccessSwitch({
  on,
  onChange,
  className,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  className?: string;
}) {
  const labelId = useId();
  const noteId = useId();
  return (
    <div className={cn("flex items-start justify-between gap-6", className)}>
      <div className="min-w-0">
        <span id={labelId} className="text-sm text-fg">
          Let this key push sandboxes too
        </span>
        <p id={noteId} className="mt-0.5 text-pretty text-xs leading-relaxed text-fg-subtle">
          One key for traces and evals. It becomes a secret key: keep it out of client code.
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={labelId}
        aria-describedby={noteId}
        onClick={() => onChange(!on)}
        className={cn(
          "relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-120 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
          on ? "bg-switch-on" : "bg-line-strong",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "inline-block size-4 rounded-full transition-transform duration-200 ease-out motion-reduce:transition-none",
            on ? "translate-x-[18px] bg-switch-thumb-on" : "translate-x-0.5 bg-fg",
          )}
        />
      </button>
    </div>
  );
}
