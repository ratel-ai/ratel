"use client";

import { useSyncExternalStore } from "react";
import type { StarterDraftsResult } from "@/lib/console/onboarding/flow/starter-setup";
import type { RangePreset } from "@/lib/synthesis/dashboard";
import type { AlertWordsDraft } from "@/lib/views/alerts/words";
import type { DraftedWidget } from "@/lib/views/ask/domain";
import type { ScorerWordsDraft } from "@/lib/views/scorers/words";

/**
 * The starter setup the project agent drafts from the project's description, once, right after
 * the project is made: a scorer, an alert and a dashboard. Each step of the flow then opens on its
 * draft, which the person reviews, changes, skips or saves on its own. Nothing is saved here: a
 * draft is saved only by its step's own button.
 *
 * Kept in the tab (`sessionStorage`), so a reload keeps the drafts and never asks again: one
 * generation per project and tab. A draft still in flight when the tab reloads is lost, not asked
 * for again. Never on the server, where one module serves every request.
 */

export type StarterKind = "scorer" | "alert" | "dashboard";

export type StarterEntry =
  | { status: "pending" }
  | { status: "none" }
  | { status: "dismissed" }
  | { status: "ready"; draft: StarterDraft[StarterKind] };

export type StarterDraft = {
  scorer: ScorerWordsDraft;
  alert: AlertWordsDraft;
  dashboard: {
    askId: string;
    title: string;
    widgets: DraftedWidget[];
    range: RangePreset | null;
    leftOut: number;
  };
};

type Stored = { description: string } & Record<StarterKind, StarterEntry>;

const KINDS: readonly StarterKind[] = ["scorer", "alert", "dashboard"];
const inFlight = new Set<string>();
const listeners = new Set<() => void>();

/**
 * Asks the project agent for the three drafts of a new project, from its description. A second
 * call for the same project in this tab asks nothing: the first one's drafts stay.
 */
export function startStarterDrafts(
  projectId: string,
  description: string,
  projectName: string,
): void {
  const text = description.trim();
  // A tab that keeps nothing would lose the drafts it pays for: none are asked.
  if (typeof window === "undefined" || !text || !storage() || read(projectId)) return;
  // Also when the tab keeps nothing (a blocked storage): one ask per project while it runs.
  if (KINDS.some((kind) => inFlight.has(`${projectId}:${kind}`))) return;
  write(projectId, {
    description: text,
    scorer: { status: "pending" },
    alert: { status: "pending" },
    dashboard: { status: "pending" },
  });
  // One request for the three, and not a Server Action: the browser sends those one at a time.
  for (const kind of KINDS) inFlight.add(`${projectId}:${kind}`);
  void fetch(`/onboarding/${encodeURIComponent(projectId)}/starter-drafts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ description: text }),
  })
    .then((response) => (response.ok ? (response.json() as Promise<StarterDraftsResult>) : null))
    .catch(() => null)
    .then((result) => {
      for (const kind of KINDS) {
        inFlight.delete(`${projectId}:${kind}`);
        settle(projectId, kind, entryOf(kind, result, projectName));
      }
    });
}

/** The person put the draft aside: the step shows its own fields, and the draft does not come back. */
export function dismissStarterDraft(projectId: string, kind: StarterKind): void {
  settle(projectId, kind, { status: "dismissed" });
}

/** A step's draft, as it arrives: none while there is no description. */
export function useStarterDraft<K extends StarterKind>(
  projectId: string,
  kind: K,
): (StarterEntry & { draft?: StarterDraft[K] }) | null {
  const raw = useSyncExternalStore(
    subscribe,
    () => storage()?.getItem(keyOf(projectId)) ?? null,
    () => null,
  );
  if (raw === null) return null;
  const entry = parse(raw)?.[kind] ?? null;
  // Pending with nothing in flight: the tab reloaded while it was asked. It is not asked again.
  if (entry?.status === "pending" && !inFlight.has(`${projectId}:${kind}`)) return null;
  return entry as (StarterEntry & { draft?: StarterDraft[K] }) | null;
}

function entryOf(
  kind: StarterKind,
  result: StarterDraftsResult | null,
  projectName: string,
): StarterEntry {
  if (!result) return NONE;
  switch (kind) {
    case "scorer":
      return result.scorer.status === "drafted"
        ? { status: "ready", draft: result.scorer.draft }
        : NONE;
    case "alert":
      return result.alert.status === "drafted"
        ? { status: "ready", draft: result.alert.draft }
        : NONE;
    case "dashboard": {
      const drafted = result.dashboard;
      if (drafted.status !== "drafted" || drafted.widgets.length === 0) return NONE;
      return {
        status: "ready",
        draft: {
          askId: drafted.askId,
          title: `${projectName.trim() || "Agent"} overview`,
          widgets: drafted.widgets,
          range: drafted.range,
          leftOut: drafted.refused.length,
        },
      };
    }
  }
}

const NONE: StarterEntry = { status: "none" };

function settle(projectId: string, kind: StarterKind, entry: StarterEntry): void {
  const stored = read(projectId);
  if (!stored) return;
  // A draft the person put aside stays aside, even when its answer comes later.
  if (stored[kind].status === "dismissed") return;
  write(projectId, { ...stored, [kind]: entry });
}

function read(projectId: string): Stored | null {
  const raw = storage()?.getItem(keyOf(projectId));
  return raw ? parse(raw) : null;
}

function write(projectId: string, value: Stored): void {
  try {
    storage()?.setItem(keyOf(projectId), JSON.stringify(value));
  } catch {
    // A full or blocked storage keeps no drafts: the steps show their own fields.
  }
  for (const listener of listeners) listener();
}

function parse(raw: string): Stored | null {
  try {
    return JSON.parse(raw) as Stored;
  } catch {
    return null;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function keyOf(projectId: string): string {
  return `ratel.onboarding.starters.${projectId}`;
}
