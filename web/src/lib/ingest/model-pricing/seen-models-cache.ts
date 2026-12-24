import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { listSeenModels, type SeenModel } from "./store";

/**
 * The models a project's calls used, cached per project in this process. {@link listSeenModels}
 * groups 30 days of model calls; on a busy project that read takes long, and Settings > General
 * ran it on each load. The list changes slowly: a few minutes old is still right for "the models
 * you used". A price changes the counts only once its re-price restates the stored calls: the
 * re-price after a save or a reset calls `invalidate`, so the next load counts them again.
 *
 * Rules:
 * - A result younger than `freshMs` is reused. An older one is returned at once, and one read in
 *   the background replaces it. Only the first load of a project, or the first after an
 *   `invalidate`, waits for the read.
 * - Loads that run together share one read.
 * - A failed read is not kept. A failed background read keeps the old result.
 * - The cache is per process: another server process can show the old counts until its own
 *   result is `freshMs` old.
 */

export type SeenModelsLookup = (projectId: string) => Promise<SeenModel[]>;

export interface SeenModelsCache {
  get(projectId: string): Promise<SeenModel[]>;
  /** Drops the project's result: the next `get` waits for a new read. */
  invalidate(projectId: string): void;
}

type CacheOptions = { freshMs?: number; maxEntries?: number; now?: () => number };

type Entry = {
  /** The last good result, or the first read while there is none. */
  rows: Promise<SeenModel[]>;
  readAt: number;
  refreshing: boolean;
};

const DEFAULT_FRESH_MS = 5 * 60_000;
const DEFAULT_MAX_ENTRIES = 1000;
const logger = getLogger("model-pricing/seen-models-cache");

/** Wraps `lookup` with the cache that the rules above describe. */
export function cacheSeenModels(
  lookup: SeenModelsLookup,
  {
    freshMs = DEFAULT_FRESH_MS,
    maxEntries = DEFAULT_MAX_ENTRIES,
    now = Date.now,
  }: CacheOptions = {},
): SeenModelsCache {
  const entries = new Map<string, Entry>();

  const load = (projectId: string): Promise<SeenModel[]> => {
    if (entries.size >= maxEntries) entries.clear();
    // `refreshing` until the first read ends, so a slow first read does not start a second one.
    const entry: Entry = { rows: lookup(projectId), readAt: now(), refreshing: true };
    entries.set(projectId, entry);
    entry.rows.then(
      () => {
        entry.readAt = now();
        entry.refreshing = false;
      },
      () => {
        if (entries.get(projectId) === entry) entries.delete(projectId);
      },
    );
    return entry.rows;
  };

  const refresh = (projectId: string, entry: Entry): void => {
    entry.refreshing = true;
    lookup(projectId).then(
      (rows) => {
        // An invalidate during the read dropped this entry: its result may be old already.
        if (entries.get(projectId) !== entry) return;
        entries.set(projectId, { rows: Promise.resolve(rows), readAt: now(), refreshing: false });
      },
      (err: unknown) => {
        entry.refreshing = false;
        logger.warn({ err, project_id: projectId }, "seen models refresh failed");
      },
    );
  };

  return {
    get(projectId) {
      const entry = entries.get(projectId);
      if (!entry) return load(projectId);
      if (now() - entry.readAt >= freshMs && !entry.refreshing) refresh(projectId, entry);
      return entry.rows;
    },
    invalidate(projectId) {
      entries.delete(projectId);
    },
  };
}

/** The cache of this process, over the app's database. */
export const seenModels: SeenModelsCache = cacheSeenModels((projectId) =>
  listSeenModels(projectId, getDb()),
);
