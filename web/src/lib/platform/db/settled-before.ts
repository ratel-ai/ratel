import { sql } from "drizzle-orm";

/**
 * The newest receipt time this sweep may consume — the crux of never losing a
 * span.
 *
 * `received_at` defaults to `now()`, which Postgres evaluates at *transaction
 * start*, and `insertOtelSpans` wraps a whole export in one transaction. So a
 * slow export commits rows stamped with its `BEGIN`, which a watermark that had
 * meanwhile advanced past that instant would skip permanently — a fixed lag only
 * narrows that window to "exports slower than the lag", it does not close it.
 *
 * The oldest in-flight transaction's `xact_start` closes it exactly: nothing
 * still uncommitted anywhere can later produce a row older than that. Our own
 * transaction is in that set and its `xact_start` *is* `now()`, so the clamp
 * only ever tightens, never loosens.
 *
 * The lag stays as the floor for the one case the clamp can't see: if the app's
 * role ever loses visibility of other backends' `xact_start` (it has it today —
 * every connection uses the same role), those rows read NULL and drop out of the
 * `min`, leaving the lag as the bound.
 */
export function settledBefore(visibilityLagMs: number) {
  // Lag inlined rather than bound: an integer we just validated, and a literal
  // keeps the interval's type unambiguous.
  return sql`least(
    now() - ${sql.raw(String(visibilityLagMs))} * interval '1 millisecond',
    coalesce(
      (
        select min(activity.xact_start)
        from pg_stat_activity as activity
        where activity.datname = current_database()
          and activity.xact_start is not null
      ),
      now()
    )
  )`;
}
