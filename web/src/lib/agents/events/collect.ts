import { agentsOrganizationIds } from "@/lib/agents/gate";
import type { DrainStep } from "@/lib/contracts/registry";
import { getDb } from "@/lib/platform/db/client";
import { alertsEventSource } from "./sources/alerts";
import { githubEventSource } from "./sources/github";
import { scorerDefinitionsEventSource } from "./sources/scorer-definitions";
import { scorersEventSource } from "./sources/scorers";
import { tracesEventSource } from "./sources/traces";
import { createDrizzleEventStore, type EventStore } from "./store";
import type { EventSource } from "./types";

/**
 * The drain steps of the event outbox (spec 5.2). Each minute tick, `agent_events_collect` asks
 * every source what happened in the last two hours in the projects whose organization has the
 * `agents` flag on, and writes the events; the dedupe key makes a second sight of an event write
 * nothing, so the look-back costs no duplicates and a missed tick loses nothing. A source with a
 * position of its own (`github`) reads from there instead, and `commit` moves it. With the flag
 * off nowhere, it reads no source. `agent_events_prune` deletes events older than 30 days.
 */

/** How far back each collect reads. */
export const LOOKBACK_MS = 2 * 60 * 60_000;

export type CollectDeps = {
  store: () => Pick<EventStore, "record" | "projects">;
  sources: () => readonly EventSource[];
  /** The organizations, of those given, with the `agents` flag on. */
  allowed: (organizationIds: string[]) => Promise<string[]>;
  now: () => Date;
};

export const defaultCollectDeps: CollectDeps = {
  store: () => createDrizzleEventStore(getDb()),
  sources: () => defaultEventSources(),
  allowed: (organizationIds) => agentsOrganizationIds(organizationIds.map((id) => ({ id }))),
  now: () => new Date(),
};

/**
 * The sources: alerts, scorer windows, scorer definitions, traces, and the GitHub events of
 * linked repositories (only where `githubRepositories` is on).
 */
export function defaultEventSources(): EventSource[] {
  return [
    alertsEventSource(getDb),
    scorersEventSource(getDb),
    scorerDefinitionsEventSource(getDb),
    tracesEventSource(getDb),
    githubEventSource(getDb),
  ];
}

export function eventsCollectStep(deps: CollectDeps = defaultCollectDeps): DrainStep {
  return {
    name: "agent_events_collect",
    phase: "before",
    run: async () => {
      const store = deps.store();
      const all = await store.projects();
      const organizations = new Set(
        await deps.allowed([...new Set(all.map((project) => project.organizationId))]),
      );
      const projects = all.filter((project) => organizations.has(project.organizationId));
      if (projects.length === 0) return { agentEventsCollected: 0, agentEventsWritten: 0 };
      const now = deps.now();
      const window = { projects, since: new Date(now.getTime() - LOOKBACK_MS), now };
      let collected = 0;
      let written = 0;
      for (const source of deps.sources()) {
        const events = await source.collect(window);
        collected += events.length;
        written += await store.record(events);
        await source.commit?.(events);
      }
      return { agentEventsCollected: collected, agentEventsWritten: written };
    },
  };
}

export function eventsPruneStep(
  prune: () => Promise<number> = () => createDrizzleEventStore(getDb()).prune(new Date()),
): DrainStep {
  return {
    name: "agent_events_prune",
    phase: "after",
    run: async () => ({ agentEventsPruned: await prune() }),
  };
}
