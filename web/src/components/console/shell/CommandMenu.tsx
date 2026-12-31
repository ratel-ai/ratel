"use client";

import { Dialog } from "@base-ui/react/dialog";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { Pending } from "@ratel/design-system/pending";
import { CornerDownLeft, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { type KeyboardEvent, useId, useMemo, useState, useTransition } from "react";
import { type CommandEntry, NEW_PROJECT_ENTRY } from "@/lib/console/navigation";
import { askForNewProject } from "@/lib/console/new-project";
import { searchCommands } from "@/lib/console/scope/command-search";
import type { ConsoleOrganization } from "@/lib/console/shell-data";
import { track } from "@/lib/platform/track-client";

export type CommandAction = {
  id: string;
  label: string;
  group: string;
  keywords?: readonly string[];
  run: () => void;
};

type Item = (CommandEntry & { run?: undefined }) | (CommandAction & { href: string });

/** Upstream's `command_palette_used` properties for a chosen result. */
export function commandPaletteUsed(
  item: { href: string; id?: string; run?: () => void },
  query: string,
  position: number,
  trigger: "keyboard" | "pointer",
) {
  return {
    destination: item.run ? `action:${item.id}` : item.href,
    query_length: query.length,
    result_position: position,
    trigger,
  };
}

/**
 * What ⌘K says it searches. With the edition's scope switcher the projects are switched there and
 * the wording is upstream's; open source lists the projects in ⌘K and says so.
 */
export function commandSearchLabel(projectsInSwitcher: boolean): string {
  return projectsInSwitcher ? "Search pages and actions" : "Search pages and projects";
}

/** ⌘K: every page and project and the few actions worth a shortcut, searched by name or intent. */
export function CommandMenu({
  open,
  onOpenChange,
  entries,
  actions,
  projectsInSwitcher = false,
  organization,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: readonly CommandEntry[];
  actions: readonly CommandAction[];
  /** The edition's scope switcher holds the projects (see `commandSearchLabel`). */
  projectsInSwitcher?: boolean;
  /** For the edition's hook on "New project". */
  organization?: ConsoleOrganization;
}) {
  const label = commandSearchLabel(projectsInSwitcher);
  const router = useRouter();
  // Outside the dialog, so the page still dims after the palette has closed.
  const [opening, startOpening] = useTransition();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const items = useMemo<Item[]>(
    () => [...entries, ...actions.map((action) => ({ ...action, href: "" }))],
    [entries, actions],
  );
  const results = useMemo(() => searchCommands(items, query).slice(0, 40), [items, query]);
  const active = Math.min(activeIndex, Math.max(0, results.length - 1));

  function reset() {
    setQuery("");
    setActiveIndex(0);
  }

  function choose(item: Item, position: number, trigger: "keyboard" | "pointer") {
    onOpenChange(false);
    reset();
    track("command_palette_used", commandPaletteUsed(item, query, position, trigger));
    if (item.run) item.run();
    else {
      const go = () => startOpening(() => router.push(item.href));
      if (item.id === NEW_PROJECT_ENTRY) void askForNewProject(organization, go);
      else go();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(results.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      const entry = results[active];
      if (entry) {
        event.preventDefault();
        choose(entry, active, "keyboard");
      }
    }
  }

  return (
    <>
      <Pending when={opening} reach="page" />
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          if (!next) reset();
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-dialog bg-scrim transition-opacity duration-160 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
          <Dialog.Popup
            data-tour-surface="command-menu"
            className="fixed top-[14vh] left-1/2 z-dialog flex w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-2xl bg-overlay text-fg shadow-dialog outline-none focus-visible:outline-none transition-[scale,opacity] duration-160 ease-enter data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none"
          >
            <Dialog.Title className="sr-only">{label}</Dialog.Title>
            <div className="flex h-12 items-center gap-2.5 border-b border-line px-4">
              <Search className="size-4 shrink-0 text-fg-subtle" aria-hidden />
              <input
                // biome-ignore lint/a11y/noAutofocus: the dialog exists to type into
                autoFocus
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={results[active] ? `${listId}-${active}` : undefined}
                aria-label={label}
                placeholder={`${label}…`}
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setActiveIndex(0);
                }}
                onKeyDown={onKeyDown}
                className="h-full min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-faint focus-visible:outline-none max-md:text-base"
              />
              <Kbd>Esc</Kbd>
            </div>
            <div
              id={listId}
              role="listbox"
              aria-label="Results"
              className="max-h-[min(24rem,60vh)] overflow-y-auto p-1.5"
            >
              {results.length === 0 ? (
                <p className="px-3 py-8 text-center text-sm text-fg-muted">
                  No page or {projectsInSwitcher ? "action" : "project"} matches “{query}”.
                </p>
              ) : null}
              {results.map((entry, index) => {
                const heading =
                  index === 0 || results[index - 1]?.group !== entry.group ? entry.group : null;
                return (
                  <div key={entry.id} role="presentation">
                    {heading ? (
                      <div
                        role="presentation"
                        className="px-2.5 pt-2.5 pb-1 text-xs font-medium text-fg-subtle"
                      >
                        {heading}
                      </div>
                    ) : null}
                    {/* biome-ignore lint/a11y/useKeyWithClickEvents: the combobox input drives the keyboard through aria-activedescendant */}
                    <div
                      id={`${listId}-${index}`}
                      role="option"
                      tabIndex={-1}
                      aria-selected={index === active}
                      onMouseMove={() => setActiveIndex(index)}
                      onClick={() => choose(entry, index, "pointer")}
                      className={cn(
                        "flex h-9 cursor-pointer items-center gap-2 rounded-md px-2.5 text-ui text-fg-muted",
                        index === active && "bg-hover text-fg",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                      {index === active ? (
                        <CornerDownLeft className="size-3.5 text-fg-subtle" aria-hidden />
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex items-center gap-3 border-t border-line px-4 py-2 text-xs text-fg-subtle">
              <span className="inline-flex items-center gap-1">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd> to move
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>↵</Kbd> to open
              </span>
              <span className="ml-auto inline-flex items-center gap-1">
                <Kbd>G</Kbd> then a letter jumps
              </span>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
