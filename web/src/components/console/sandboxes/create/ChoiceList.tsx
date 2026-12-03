"use client";

import { cn } from "@ratel/design-system/cn";
import { type ReactNode, useId } from "react";

export type Choice = {
  value: string;
  title: ReactNode;
  meta?: ReactNode;
  /** Right side: a badge or a link. */
  aside?: ReactNode;
  icon?: ReactNode;
  /** A row that the person sees but cannot pick: muted, with no action. */
  disabled?: boolean;
};

/** A radio group of rows in one frame: the wizard's way to pick a repository, an agent or a path. */
export function ChoiceList({
  label,
  choices,
  value,
  onChange,
  disabled = false,
  className,
}: {
  label: string;
  choices: readonly Choice[];
  value: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const name = useId();
  return (
    <fieldset
      className={cn("flex flex-col divide-y divide-line rounded-lg border border-line", className)}
    >
      <legend className="sr-only">{label}</legend>
      {choices.map((choice) => {
        const checked = choice.value === value;
        const off = disabled || choice.disabled === true;
        return (
          <div
            key={choice.value}
            className={cn("flex items-center gap-3 px-4 py-3", choice.disabled && "opacity-60")}
          >
            <label
              className={cn(
                "flex min-w-0 flex-1 items-center gap-3",
                choice.disabled ? "cursor-not-allowed" : "cursor-pointer",
              )}
            >
              <input
                type="radio"
                name={name}
                value={choice.value}
                checked={checked}
                disabled={off}
                onChange={() => onChange(choice.value)}
                className="peer sr-only"
              />
              <span
                aria-hidden
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded-full border peer-focus-visible:ring-2 peer-focus-visible:ring-focus",
                  checked ? "border-accent-mark" : "border-line-strong",
                )}
              >
                {checked ? <span className="size-2 rounded-full bg-accent-mark" /> : null}
              </span>
              {choice.icon ? (
                <span className="shrink-0 text-fg-subtle [&_svg]:size-4">{choice.icon}</span>
              ) : null}
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-ui font-medium text-fg">{choice.title}</span>
                {choice.meta ? (
                  <span className="truncate text-xs text-fg-subtle">{choice.meta}</span>
                ) : null}
              </span>
            </label>
            {choice.aside ? (
              <span className="flex shrink-0 items-center gap-2">{choice.aside}</span>
            ) : null}
          </div>
        );
      })}
    </fieldset>
  );
}
