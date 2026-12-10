import { cacheLife } from "next/cache";
import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { createDrizzleAgentStore } from "../agents/adapters/drizzle-store";
import type { AgentOverride } from "../agents/domain/overrides";
import type { EntityWindow } from "./queries";
import { readTopology, type Topology } from "./topology";

/**
 * The map of the Overview across requests (ADR-0027). Its four raw-span aggregates take seconds on
 * a large project, so one server reads them at most every few minutes for a project and window.
 *
 * The project's agent overrides are part of the key: hiding, renaming or merging an agent reads a
 * new entry on the next visit, on every server. A new span does not: it shows within minutes.
 */

/** Seconds. After `revalidate` a visit gets the entry and reads it again in the background; after `expire` it waits. */
export const TOPOLOGY_CACHE_LIFE = { stale: 60, revalidate: 5 * 60, expire: 15 * 60 } as const;

/** What the cached map is keyed by: plain values, so the same request repeats the same key. */
export interface TopologyCacheKey {
  projectId: string;
  /** ISO instants. The Overview's windows are whole UTC days, so the key holds for a day. */
  since: string;
  until: string;
  environment: string | null;
  /** Sorted by agent key. */
  overrides: AgentOverride[];
}

export function topologyCacheKey(
  projectId: string,
  window: EntityWindow,
  overrides: readonly AgentOverride[],
): TopologyCacheKey {
  return {
    projectId,
    since: window.since.toISOString(),
    until: window.until.toISOString(),
    environment: window.environment ?? null,
    overrides: [...overrides]
      .sort((a, b) => a.agentKey.localeCompare(b.agentKey))
      .map(({ agentKey, displayName, hidden, mergedInto }) => ({
        agentKey,
        displayName,
        hidden,
        mergedInto,
      })),
  };
}

/** The map of the key, from this server's cache when it has a fresh enough one. */
export async function readCachedTopology(key: TopologyCacheKey): Promise<Topology> {
  "use cache";
  cacheLife(TOPOLOGY_CACHE_LIFE);
  const window: EntityWindow = {
    since: new Date(key.since),
    until: new Date(key.until),
    ...(key.environment === null ? {} : { environment: key.environment }),
  };
  return withStatementTimeout(
    (db) => readTopology(key.projectId, window, { agents: createDrizzleAgentStore(db), db }),
    { operation: "overview_focused_topology", timeoutMs: supplementaryReadTimeoutMs() },
  );
}
