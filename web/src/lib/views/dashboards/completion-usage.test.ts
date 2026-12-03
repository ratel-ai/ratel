import assert from "node:assert/strict";
import { test } from "node:test";
import type { MetricsDb } from "@/lib/synthesis/metrics/query";
import {
  createSavedUsageCache,
  loadCompletionUsage,
  MAX_CACHED_PROJECTS,
  USAGE_TTL_MS,
} from "./completion-usage";

/**
 * The count of a project's saved texts is kept for `USAGE_TTL_MS`: a page load inside that time
 * reads and parses nothing.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-11-27T12:00:00Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);

/** A database that answers the read of the saved texts from `texts`, and counts the reads. */
function fixture(texts: Record<string, string[]>) {
  const state = { reads: 0, counts: [] as string[][] };
  const db = {
    execute: async (query: { queryChunks?: unknown[] }) => {
      state.reads += 1;
      const project = [PROJECT, OTHER].find((id) => JSON.stringify(query).includes(id)) ?? "";
      return { rows: (texts[project] ?? []).map((text) => ({ text })) };
    },
  } as unknown as MetricsDb;
  const deps = {
    db,
    sample: async () => ({ columns: [], rows: [] }),
    count: async (found: readonly string[]) => {
      state.counts.push([...found]);
      return { uses: { [`n:${found.length}`]: 1 }, together: {} };
    },
  };
  return { state, deps };
}

test("two loads within the TTL read and parse the saved texts once", async () => {
  const texts = { [PROJECT]: ["select count(*) from traces"] };
  const { state, deps } = fixture(texts);
  const cache = createSavedUsageCache();
  const first = await loadCompletionUsage(PROJECT, { ...deps, cache, now: NOW });
  texts[PROJECT].push("select count(*) from events");
  const second = await loadCompletionUsage(PROJECT, {
    ...deps,
    cache,
    now: later(USAGE_TTL_MS - 1),
  });
  assert.deepEqual([state.reads, state.counts.length], [1, 1]);
  assert.deepEqual(second.uses, first.uses);
  // After the TTL the texts are read again.
  const third = await loadCompletionUsage(PROJECT, { ...deps, cache, now: later(USAGE_TTL_MS) });
  assert.deepEqual([state.reads, state.counts.length], [2, 2]);
  assert.deepEqual(third.uses, { "n:2": 1 });
});

test("two loads at the same time parse once", async () => {
  const { state, deps } = fixture({ [PROJECT]: ["select count(*) from traces"] });
  const cache = createSavedUsageCache();
  await Promise.all([
    loadCompletionUsage(PROJECT, { ...deps, cache, now: NOW }),
    loadCompletionUsage(PROJECT, { ...deps, cache, now: NOW }),
  ]);
  assert.equal(state.counts.length, 1);
});

test("each project has its own count", async () => {
  const { state, deps } = fixture({ [PROJECT]: ["a"], [OTHER]: ["b", "c"] });
  const cache = createSavedUsageCache();
  const own = await loadCompletionUsage(PROJECT, { ...deps, cache, now: NOW });
  const other = await loadCompletionUsage(OTHER, { ...deps, cache, now: NOW });
  assert.deepEqual(state.counts, [["a"], ["b", "c"]]);
  assert.deepEqual([own.uses, other.uses], [{ "n:1": 1 }, { "n:2": 1 }]);
});

test("a read that fails is not kept", async () => {
  const { state, deps } = fixture({ [PROJECT]: ["a"] });
  const cache = createSavedUsageCache();
  const failing = {
    execute: async () => {
      throw new Error("no connection");
    },
  } as unknown as MetricsDb;
  await assert.rejects(loadCompletionUsage(PROJECT, { ...deps, db: failing, cache, now: NOW }));
  await loadCompletionUsage(PROJECT, { ...deps, cache, now: NOW });
  assert.equal(state.counts.length, 1);
});

test("the cache keeps a bounded number of projects: the oldest goes first", async () => {
  assert.ok(MAX_CACHED_PROJECTS > 0);
  const cache = createSavedUsageCache(2);
  const loads: string[] = [];
  const read = (project: string) =>
    cache.read(project, NOW.getTime(), async () => {
      loads.push(project);
      return { uses: {}, together: {} };
    });
  for (const project of ["a", "b", "a", "c", "b", "c", "a"]) await read(project);
  // c pushed a out; b and c stayed.
  assert.deepEqual(loads, ["a", "b", "c", "a"]);
});
