"use client";

import { BellPlus } from "lucide-react";
import { usePathname } from "next/navigation";
import { type ReactNode, useSyncExternalStore } from "react";
import type { PageEffect } from "@/lib/views/home/effects";

/**
 * The Overview's setup: what an accepted card touched lights up where the
 * Overview shows it. Every row there names what it shows (`data-entity="alert:<id> tool:<name>"`); an effect
 * finds its rows, scrolls the first into view and flashes them. A thing the column does not list
 * yet (an alert just created, before the page reads it again) gets its own row until it does
 * (`JustCreated`).
 */

const FLASH_MS = 2_400;
/** A thing created on this visit, with the project it belongs to (`/project/<id>`). */
type Created = PageEffect & { project: string | null };
const NONE: readonly Created[] = [];
let created: readonly Created[] = NONE;

function projectOf(pathname: string | null): string | null {
  return pathname?.match(/^\/project\/[^/]+/)?.[0] ?? null;
}
const listeners = new Set<() => void>();

/** `after`: the page goes there this many ms later. */
export function lightUp(effects: readonly PageEffect[], after = 0): void {
  const added = effects.filter((effect) => effect.change === "created" && effect.label);
  if (added.length > 0) {
    const project = projectOf(window.location.pathname);
    created = [...added.map((effect) => ({ ...effect, project })), ...created];
    for (const listener of listeners) listener();
  }
  // After the new rows are drawn.
  const show = () => requestAnimationFrame(() => requestAnimationFrame(() => flash(effects)));
  if (after > 0) window.setTimeout(show, after);
  else show();
}

function flash(effects: readonly PageEffect[]) {
  const rows = effects.flatMap((effect) =>
    entityRows(effect.entity).map((row) => ({ row, change: effect.change })),
  );
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  rows[0]?.row.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
  for (const { row, change } of rows) {
    delete row.dataset.flash;
    void row.offsetWidth;
    row.dataset.flash = change;
    window.setTimeout(() => {
      if (row.dataset.flash === change) delete row.dataset.flash;
    }, FLASH_MS);
  }
}

/** The page's rows that show a thing, wherever the Overview draws them; never the agent's own block. */
export function entityRows(entity: string): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(`[data-entity~="${CSS.escape(entity)}"]`),
  ].filter((row) => !row.closest("[data-overview-agent]"));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The things of one kind created on this visit that the column does not list yet, as rows above
 * its own; without them and without rows of its own, the column's empty state.
 */
export function JustCreated({
  kind,
  hasRows,
  listed = [],
  children,
}: {
  kind: "alert";
  hasRows: boolean;
  /** The things the column lists itself (`alert:<id>`): once the page has them, no extra row. */
  listed?: readonly string[];
  children: ReactNode;
}) {
  const all = useSyncExternalStore(
    subscribe,
    () => created,
    () => NONE,
  );
  // Only this project's: the list outlives a move to another project.
  const project = projectOf(usePathname());
  const mine = all.filter(
    (effect) =>
      effect.project === project &&
      effect.entity.startsWith(`${kind}:`) &&
      !listed.includes(effect.entity),
  );
  if (mine.length === 0) return <>{children}</>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ul className="divide-y divide-line">
        {mine.map((effect) => (
          <li key={effect.entity}>
            <span
              className="flex min-h-11 items-center gap-3 px-4 py-2.5"
              data-entity={effect.entity}
            >
              <BellPlus aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-success" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-ui font-medium break-words text-fg">{effect.label}</span>
                <span className="text-xs text-fg-subtle">Just created · no data yet</span>
              </span>
            </span>
          </li>
        ))}
      </ul>
      {hasRows ? <div className="border-t border-line">{children}</div> : null}
    </div>
  );
}
