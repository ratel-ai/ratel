import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import { REPORTED_OUTCOME_KEYS, REPORTED_OUTCOME_WORDS } from "@/lib/ingest/otlp/reported-outcome";
import { FAILED_RUN_OUTCOMES } from "@/lib/readings/trace-signals/signals/run-outcome";

/**
 * The failed-run rule (`runStatusOf` in `readings/trace-signals/signals/run-outcome.ts`) in SQL,
 * for the reads that count runs in the database: a run failed when its root span failed or its
 * last step (model call or tool call) failed. `run-status.integration.test.ts` pins these to the pure rule.
 *
 * Only the failure half is here: a cut-off model call (aborted) needs the call's finish reason
 * and the calls before it, which only the facts read (`otel-facts.ts`) has. An aborted run is
 * not failed, so failed counts agree on every surface.
 */

type Expr = SQL | AnyColumn;

/**
 * The root span says the run failed: an error status, a failed `ratel.run.outcome`
 * (`rootFailed`), or a failed reported outcome (`reportedOutcomeOf`, first known word wins).
 */
export function rootFailedSql(statusCode: Expr, attributes: Expr): SQL<boolean> {
  const outcome = sql`lower(btrim(${attributes} ->> 'ratel.run.outcome'))`;
  return sql<boolean>`(${statusCode} = 2 or coalesce(${outcome} in (${sql.join([...FAILED_RUN_OUTCOMES].map(literal), sql`, `)}), false) or coalesce(${reportedOutcomeSql(attributes)} = 'failed', false))`;
}

/**
 * Per trace, in a query grouped by trace over `otel_spans`: whether its last step (the
 * latest-starting `llm_call` or `tool` span, FCI-73) ended with an error status. False when it
 * made none.
 */
export function lastStepFailedSql(span: {
  statusCode: Expr;
  spanClass: Expr;
  startedAt: Expr;
  spanId: Expr;
}): SQL<boolean> {
  return sql<boolean>`coalesce((array_agg(${span.statusCode} = 2 order by ${span.startedAt} desc, ${span.spanId} desc) filter (where ${span.spanClass} in ('llm_call', 'tool')))[1], false)`;
}

/** `reportedOutcomeOf` over a span's attributes: 'completed', 'failed', 'stopped' or null. */
function reportedOutcomeSql(attributes: Expr): SQL {
  const byKey = REPORTED_OUTCOME_KEYS.map((key) => {
    const value = sql`lower(btrim(${attributes} ->> ${literal(key)}))`;
    const whens = [...REPORTED_OUTCOME_WORDS].map(
      ([word, outcome]) => sql`when ${literal(word)} then ${literal(outcome)}`,
    );
    return sql`(case ${value} ${sql.join(whens, sql` `)} end)`;
  });
  return sql`coalesce(${sql.join(byKey, sql`, `)})`;
}

/** A fixed word as an SQL literal: inlined, not bound, so the expression can sit in a GROUP BY. */
function literal(value: string): SQL {
  return sql.raw(`'${value.replaceAll("'", "''")}'`);
}
