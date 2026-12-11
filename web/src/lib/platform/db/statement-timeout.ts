import { type Span, SpanStatusCode, trace } from "@opentelemetry/api";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { type Config, getConfig } from "@/config";
import { CONFIG_DEFAULTS } from "@/config-defaults";
import { getDb } from "@/lib/platform/db/client";
import type * as schema from "@/lib/platform/db/tables";

/**
 * The db surface a bounded read runs against. Typed as the base database rather
 * than the pool-specific `getDb()` return so the same callback accepts both the
 * pool and an open transaction (and a test PGlite).
 */
export type BoundReadDb = NodePgDatabase<typeof schema>;

/** The subset of the read span this module drives (real Span satisfies it). */
type BoundReadSpan = Pick<Span, "end" | "recordException" | "setStatus">;

type StartActiveSpan = <T>(
  name: string,
  callback: (span: BoundReadSpan) => Promise<T>,
) => Promise<T>;

export interface StatementTimeoutOptions {
  operation: string;
  db?: BoundReadDb;
  timeoutMs?: number | null;
  /**
   * False: the planner joins with hashes or merges, never with nested loops. For a read that joins
   * many rows of one project. The planner expects one row from a project that its statistics do not
   * know yet, and nested loops over such scans take the square of the rows.
   */
  nestedLoops?: boolean;
  startActiveSpan?: StartActiveSpan;
}

/**
 * Default per-read `statement_timeout`. Heavy trace/experiment aggregates that
 * exceed this fail fast (Postgres cancels them) instead of hanging until the
 * ALB idle timeout closes the connection — letting the caller degrade
 * gracefully. Protective by default; set `database.readTimeoutMs` (DATABASE_READ_TIMEOUT_MS) to 0 to
 * disable.
 */
export const DEFAULT_READ_TIMEOUT_MS = CONFIG_DEFAULTS.database.readTimeoutMs;
export const DEFAULT_SUPPLEMENTARY_READ_TIMEOUT_MS =
  CONFIG_DEFAULTS.database.supplementaryReadTimeoutMs;

/**
 * Run `read` under a transaction-scoped `statement_timeout` so a runaway
 * aggregate is cancelled by Postgres rather than left to exhaust the request.
 * The timeout is applied with `SET LOCAL` semantics (via `set_config(..., true)`)
 * so it never leaks to other statements on the pooled connection. When the
 * timeout is disabled (`timeoutMs === null`) the read runs directly, preserving
 * the prior unbounded behavior exactly.
 */
export async function withStatementTimeout<T>(
  read: (db: BoundReadDb) => Promise<T>,
  dbOrOptions: BoundReadDb | StatementTimeoutOptions = getDb(),
  timeoutMs: number | null = readTimeoutMs(),
): Promise<T> {
  let db: BoundReadDb;
  let options: StatementTimeoutOptions | undefined;
  if (isStatementTimeoutOptions(dbOrOptions)) {
    options = dbOrOptions;
    db = options.db ?? getDb();
  } else {
    db = dbOrOptions;
  }
  const boundedTimeoutMs = options
    ? options.timeoutMs === undefined
      ? readTimeoutMs()
      : options.timeoutMs
    : timeoutMs;
  const operation = (options?.operation ?? read.name) || "unknown";
  const startActiveSpan = options?.startActiveSpan ?? defaultStartActiveSpan;

  return startActiveSpan(`db.read ${operation}`, async (span) => {
    // `await` inside the try (not `return read(...)`) so the span spans the
    // whole read — otherwise `finally` ends it before the promise settles — and
    // so a thrown/cancelled read is caught here rather than escaping unmarked.
    try {
      const settings = [
        ...(boundedTimeoutMs === null ? [] : [["statement_timeout", String(boundedTimeoutMs)]]),
        // The planner prices a loop that it cannot avoid so high that it would also compile the query.
        ...(options?.nestedLoops === false
          ? [
              ["enable_nestloop", "off"],
              ["jit", "off"],
            ]
          : []),
      ];
      if (settings.length === 0) return await read(db);
      return await db.transaction(async (tx) => {
        await tx.execute(
          sql`select ${sql.join(
            settings.map(([name, value]) => sql`set_config(${name}, ${value}, true)`),
            sql`, `,
          )}`,
        );
        return read(tx);
      });
    } catch (error) {
      // Mark the failed read so it reads as errored in the waterfall this tier
      // exists to make legible, not as a normal-looking span.
      span.recordException(error instanceof Error ? error : { message: String(error) });
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      span.end();
    }
  });
}

/**
 * Resolve the bounded-read timeout in milliseconds, or `null` when explicitly
 * disabled. Unset keeps the protective default, and a malformed value fails the
 * config, so a misconfiguration can never silently remove the guard; only an
 * explicit `0` turns it off.
 */
export function readTimeoutMs(config: Pick<Config, "database"> = getConfig()): number | null {
  return orOff(config.database.readTimeoutMs);
}

/**
 * Resolve the shorter timeout for non-essential reads that can degrade to a
 * fallback without preventing the page's primary content from rendering.
 */
export function supplementaryReadTimeoutMs(
  config: Pick<Config, "database"> = getConfig(),
): number | null {
  return orOff(config.database.supplementaryReadTimeoutMs);
}

/** `0` turns a timeout off. */
function orOff(timeoutMs: number): number | null {
  return timeoutMs === 0 ? null : timeoutMs;
}

function defaultStartActiveSpan<T>(
  name: string,
  callback: (span: BoundReadSpan) => Promise<T>,
): Promise<T> {
  return trace.getTracer("ratel.db").startActiveSpan(name, callback);
}

function isStatementTimeoutOptions(
  value: BoundReadDb | StatementTimeoutOptions,
): value is StatementTimeoutOptions {
  return "operation" in value;
}
