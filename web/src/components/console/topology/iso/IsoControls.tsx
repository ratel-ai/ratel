"use client";

import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { CalendarDays, Minus, Plus, Scan, Search } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

/** The controls of the map: find, the window of its figures, and the camera. */
export function IsoControls({
  query,
  matches,
  onQuery,
  onFind,
  flat,
  onZoom,
  onFit,
  onTurn,
}: {
  query: string;
  matches: number;
  onQuery: (query: string) => void;
  /** Opens the first match. */
  onFind: () => void;
  flat: boolean;
  onZoom: (direction: 1 | -1) => void;
  onFit: () => void;
  onTurn: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const slash = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog']"))
        return;
      event.preventDefault();
      input.current?.focus();
    };
    document.addEventListener("keydown", slash);
    return () => document.removeEventListener("keydown", slash);
  }, []);
  return (
    <div className="iso-controls text-fg-muted text-ui">
      <label
        data-control=""
        className={cn(
          SURFACE,
          "flex h-9 w-58 min-w-0 shrink cursor-text items-center gap-2 pr-1.5 pl-3 focus-within:ring-2 focus-within:ring-focus max-lg:h-11",
        )}
      >
        <Search aria-hidden className="size-4 shrink-0 text-fg-faint" strokeWidth={1.5} />
        <input
          ref={input}
          type="search"
          value={query}
          placeholder="Find a system"
          aria-label="Find a system"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-fg-faint max-lg:text-base"
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              // Else the same key also presses the name that now gets the focus.
              event.preventDefault();
              onFind();
            }
            if (event.key !== "Escape") return;
            event.stopPropagation();
            // An open card stays: it reads the same key.
            event.preventDefault();
            onQuery("");
            event.currentTarget.blur();
          }}
        />
        <span className="shrink-0 text-fg-subtle text-xs tabular-nums" aria-live="polite">
          {query.trim() ? (matches === 1 ? "1 match" : `${matches} matches`) : null}
        </span>
        {query.trim() ? null : <Kbd className="shrink-0">/</Kbd>}
      </label>
      <span
        data-control=""
        className={cn(SURFACE, "iso-range flex h-9 shrink-0 items-center gap-2 px-3")}
      >
        <CalendarDays aria-hidden className="size-4 text-fg-faint" strokeWidth={1.5} />
        Last 30 days
      </span>
      <div
        data-control=""
        className={cn(SURFACE, "iso-zoom ml-auto flex shrink-0 flex-col gap-px p-[3px]")}
      >
        <Control label="Zoom in" onClick={() => onZoom(1)}>
          <Plus aria-hidden className="size-4" strokeWidth={1.5} />
        </Control>
        <Control label="Zoom out" onClick={() => onZoom(-1)}>
          <Minus aria-hidden className="size-4" strokeWidth={1.5} />
        </Control>
        <Control label="Fit the map" onClick={onFit}>
          <Scan aria-hidden className="size-4" strokeWidth={1.5} />
        </Control>
        <Control label={flat ? "Show in 3D" : "Show in 2D"} pressed={flat} onClick={onTurn}>
          <span aria-hidden className="font-semibold text-xs">
            2D
          </span>
        </Control>
      </div>
    </div>
  );
}

const SURFACE = "rounded-lg bg-raised shadow-[var(--ds-lift-shadow)]";

function Control({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "grid h-[34px] w-8 place-items-center rounded-md outline-none transition-colors duration-150 hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transition-none max-lg:size-11",
        pressed ? "bg-selected text-fg" : "",
      )}
    >
      {children}
    </button>
  );
}
