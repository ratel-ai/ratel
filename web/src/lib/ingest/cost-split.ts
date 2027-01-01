import { and, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { loadPriceBook } from "@/lib/ingest/model-pricing/price-book";
import { events } from "@/lib/ingest/otlp/schema";
import { type PriceBook, resolvePrice } from "@/lib/ingest/pricing";
import { getDb } from "@/lib/platform/db/client";

/**
 * What the model calls' cost paid for (RP-1795): cache reads, cache writes, the
 * rest of the input and the output. The parts add up to the stored cost.
 *
 * A cache figure is null when no call reported it ("not reported"), never 0:
 * a 0 says the call read or wrote no cache. Unreported cache tokens were billed
 * as input, so their cost is in `uncachedInputCost`.
 */
export type CostSplit = {
  cacheReadCost: number | null;
  cacheWriteCost: number | null;
  uncachedInputCost: number;
  outputCost: number;
  /**
   * Cost the split cannot place: the model has no price in the project's book
   * (an emitter's own cost), or the call reported no tokens.
   */
  unsplitCost: number;
};

/** One model's priced calls, summed: the input to {@link splitCost}. */
export type CostSplitGroup = {
  model: string | null;
  inputTokens: number;
  /** Cache reads, summed over the calls that reported them. */
  cachedTokens: number;
  /** Cache writes, summed over the calls that reported them. */
  cacheWriteTokens: number;
  outputTokens: number;
  /** The stored cost of these calls. */
  costUsd: number;
  /** The calls that reported cache reads (`cached_tokens` not null). */
  cacheReadCalls: number;
  /** The calls that reported cache writes (`cache_write_tokens` not null). */
  cacheWriteCalls: number;
  /** The part of `costUsd` from calls that reported no tokens: it stays unsplit. */
  tokenlessCostUsd?: number;
};

/** The split of no priced call: nothing reported, nothing to place. */
export const NO_COST_SPLIT: CostSplit = {
  cacheReadCost: null,
  cacheWriteCost: null,
  uncachedInputCost: 0,
  outputCost: 0,
  unsplitCost: 0,
};

type CostSplitDb = Pick<ReturnType<typeof getDb>, "select">;

/**
 * Split a group's stored cost at its model's rates: each part is its tokens at
 * the model's rate on the day `at`, then all parts are scaled so they add up to the stored cost
 * (a long-context call or a re-price can make the two differ). As `costAt` in
 * pricing.ts, cache reads and writes are subsets of the input.
 */
export function splitCost(group: CostSplitGroup, book: PriceBook, at?: Date): CostSplit {
  const price = resolvePrice(group.model, book, at)?.price;
  const input = Math.max(0, group.inputTokens);
  const cached = group.cacheReadCalls > 0 ? clamp(group.cachedTokens, input) : 0;
  const written = group.cacheWriteCalls > 0 ? clamp(group.cacheWriteTokens, input - cached) : 0;
  const parts = price
    ? {
        cacheRead: cached * (price.cachedInput ?? price.input),
        cacheWrite: written * (price.cacheWrite ?? price.input),
        uncachedInput: (input - cached - written) * price.input,
        output: Math.max(0, group.outputTokens) * price.output,
      }
    : null;
  const atRates = parts
    ? parts.cacheRead + parts.cacheWrite + parts.uncachedInput + parts.output
    : 0;
  const tokenless = clamp(group.tokenlessCostUsd ?? 0, Math.max(0, group.costUsd));
  const cost = Math.max(0, group.costUsd) - tokenless;
  const scale = parts && atRates > 0 ? cost / atRates : 0;
  return {
    cacheReadCost: group.cacheReadCalls > 0 ? (parts?.cacheRead ?? 0) * scale : null,
    cacheWriteCost: group.cacheWriteCalls > 0 ? (parts?.cacheWrite ?? 0) * scale : null,
    uncachedInputCost: (parts?.uncachedInput ?? 0) * scale,
    outputCost: (parts?.output ?? 0) * scale,
    unsplitCost: tokenless + (scale > 0 ? 0 : cost),
  };
}

/** The sum of two splits. A cache figure stays null only when neither side reported it. */
export function addCostSplits(a: CostSplit, b: CostSplit): CostSplit {
  return {
    cacheReadCost: addReported(a.cacheReadCost, b.cacheReadCost),
    cacheWriteCost: addReported(a.cacheWriteCost, b.cacheWriteCost),
    uncachedInputCost: a.uncachedInputCost + b.uncachedInputCost,
    outputCost: a.outputCost + b.outputCost,
    unsplitCost: a.unsplitCost + b.unsplitCost,
  };
}

/** The split of several groups together, each at the prices of its own UTC day (YYYY-MM-DD). */
export function splitCosts(
  groups: readonly (CostSplitGroup & { day: string })[],
  book: PriceBook,
): CostSplit {
  return groups
    .map(({ day, ...group }) => splitCost(group, book, new Date(day)))
    .reduce(addCostSplits, NO_COST_SPLIT);
}

/** A split at the stored cost precision (6 places); a null cache figure stays null. */
export function roundCostSplit(split: CostSplit): CostSplit {
  const at6 = (usd: number) => Math.round(usd * 1e6) / 1e6;
  return {
    cacheReadCost: split.cacheReadCost === null ? null : at6(split.cacheReadCost),
    cacheWriteCost: split.cacheWriteCost === null ? null : at6(split.cacheWriteCost),
    uncachedInputCost: at6(split.uncachedInputCost),
    outputCost: at6(split.outputCost),
    unsplitCost: at6(split.unsplitCost),
  };
}

/**
 * The cost split of each UTC day in [since, until), keyed by day (YYYY-MM-DD).
 * Reads `events` on the same event time as `getDailyAggregates`
 * (events_project_event_time_idx), priced calls only, one group per day and
 * model, split with the project's price book.
 */
export async function getDailyCostSplit(
  projectId: string,
  since: Date,
  until?: Date,
  db: CostSplitDb = getDb(),
): Promise<Map<string, CostSplit>> {
  const eventTime = sql`coalesce(${events.occurredAt}, ${events.receivedAt})`;
  const day = sql<string>`to_char(date_trunc('day', ${eventTime}), 'YYYY-MM-DD')`;
  const total = (column: AnyPgColumn) => sql<number>`coalesce(sum(${column}), 0)::float8`;
  const [book, rows] = await Promise.all([
    loadPriceBook(projectId, db),
    db
      .select({
        day,
        model: events.model,
        inputTokens: total(events.inputTokens),
        cachedTokens: total(events.cachedTokens),
        cacheWriteTokens: total(events.cacheWriteTokens),
        outputTokens: total(events.outputTokens),
        costUsd: sql<number>`coalesce(sum(${events.costUsd}), 0)::float8`,
        cacheReadCalls: sql<number>`count(${events.cachedTokens})::int`,
        cacheWriteCalls: sql<number>`count(${events.cacheWriteTokens})::int`,
        tokenlessCostUsd: sql<number>`coalesce(sum(${events.costUsd}) filter (where coalesce(${events.inputTokens}, 0) + coalesce(${events.outputTokens}, 0) = 0), 0)::float8`,
      })
      .from(events)
      .where(
        and(
          eq(events.projectId, projectId),
          isNotNull(events.costUsd),
          gte(eventTime, since),
          until ? lt(eventTime, until) : undefined,
        ),
      )
      .groupBy(day, events.model),
  ]);

  const byDay = new Map<string, CostSplit>();
  for (const { day: key, ...group } of rows) {
    const split = splitCost(group, book, new Date(key));
    const current = byDay.get(key);
    byDay.set(key, current ? addCostSplits(current, split) : split);
  }
  return byDay;
}

function clamp(tokens: number, max: number): number {
  return Math.min(Math.max(0, tokens), Math.max(0, max));
}

function addReported(a: number | null, b: number | null): number | null {
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}
