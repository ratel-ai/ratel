"use client";

import { useSyncExternalStore } from "react";
import { draftAlertAction } from "@/app/(console)/project/[projectId]/alerts/draft-actions";
import { draftWidgetsAction } from "@/app/(console)/project/[projectId]/dashboards/ask-actions";
import { draftScorerAction } from "@/app/(console)/project/[projectId]/scorers/draft-actions";
import { dashboardTitleFrom } from "@/lib/console/onboarding/flow/dashboard-choices";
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
export function startStarterDrafts(projectId: string, description: string): void {
  const text = description.trim();
  if (typeof window === "undefined" || !text || read(projectId)) return;
  write(projectId, {
    description: text,
    scorer: { status: "pending" },
    alert: { status: "pending" },
    dashboard: { status: "pending" },
  });
  for (const kind of KINDS) {
    const key = `${projectId}:${kind}`;
    inFlight.add(key);
    void ask(projectId, kind, text)
      .catch(() => ({ status: "none" }) as const)
      .then((entry) => {
        inFlight.delete(key);
        settle(projectId, kind, entry);
      });
  }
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

async function ask(
  projectId: string,
  kind: StarterKind,
  description: string,
): Promise<StarterEntry> {
  switch (kind) {
    case "scorer": {
      const result = await draftScorerAction(projectId, description);
      return result.status === "drafted" ? { status: "ready", draft: result.draft } : NONE;
    }
    case "alert": {
      const result = await draftAlertAction(projectId, description);
      return result.status === "drafted" ? { status: "ready", draft: result.draft } : NONE;
    }
    case "dashboard": {
      const result = await draftWidgetsAction(projectId, {
        target: "dashboard",
        dashboardId: null,
        words: `A dashboard to watch this agent: ${description}`,
        range: { from: "", to: "" },
      });
      if (result.status !== "drafted" || result.widgets.length === 0) return NONE;
      return {
        status: "ready",
        draft: {
          askId: result.askId,
          title: dashboardTitleFrom(description),
          widgets: result.widgets,
          range: result.range,
          leftOut: result.refused.length,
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
