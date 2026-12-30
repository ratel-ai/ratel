import type { MetricForm } from "@/lib/contracts/query";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";
import { measuredText } from "@/lib/views/alerts/format";
import type { AlertCondition, AlertQuery } from "@/lib/views/alerts/types";

/**
 * The per-trace check of a rule: which traces (or scorer results) of a window fail it, as Sentry
 * shows the events of an issue. A rule compares one number of many traces; the check says what
 * one trace must be to push that number over. Pure and safe for the browser.
 */

/** What a check keeps: the Traces filter that says it, its RQL condition, and in words. */
export interface AlertTraceCheck {
  /** The rows the check reads: traces, or the results of one scorer. */
  table: "traces" | "scores";
  /** What it keeps, in words: "Failed traces". */
  said: string;
  /** The clause of the Traces filter that says it. Absent: every trace of the window. */
  clause?: TraceFilter;
  /** The RQL condition of the rows the rule reads, which a check never drops: the scorer. */
  scope?: string;
  /** The RQL condition of the check on `table`. Absent: every row of the scope. */
  rql?: string;
}

/** What the check reads of a rule. */
export type AlertCheckRule = Pick<AlertCondition, "operator" | "threshold"> & {
  query: AlertQuery | null;
};

const EVERY_TRACE: AlertTraceCheck = { table: "traces", said: "All traces" };
const EVERY_RESULT = "All results of the scorer";

/**
 * The check of a rule. A rule above an error rate keeps the failed traces; above a latency, a
 * time to first token, an average cost or tokens, the traces at or over the threshold. A count, a
 * sum, a rule below and a measure the Traces filter cannot say keep every trace of the window, as
 * Custom RQL text does. A scorer rule keeps the scorer's results that fail it. Null: the stored
 * query is malformed.
 */
export function alertTraceCheck({
  query,
  operator,
  threshold,
}: AlertCheckRule): AlertTraceCheck | null {
  if (!query) return null;
  const form = query.form;
  if (!form) return EVERY_TRACE;
  const scorer = form.filters.scorer?.id;
  if (scorer) return scorerCheck(form, scorer, operator, threshold);
  return operator === "above" ? (traceCheckAbove(form, threshold) ?? EVERY_TRACE) : EVERY_TRACE;
}

/** The same rows without the check: what a recovery shows. The scorer stays. */
export function withoutCheck({ table, scope }: AlertTraceCheck): AlertTraceCheck {
  return table === "scores" ? { table, said: EVERY_RESULT, scope } : EVERY_TRACE;
}

/** The traces that push a measure above its threshold, or null when no filter says them. */
function traceCheckAbove(form: MetricForm, threshold: number): AlertTraceCheck | null {
  const [{ measure, aggregation }] = form.measures;
  const value = number(threshold);
  if (measure === "error_rate")
    return {
      table: "traces",
      said: "Failed traces",
      clause: { status: "failed" },
      // The error rate's own condition (`dashboards/metric-rql.ts`).
      rql: "coalesce(root_error, has_error)",
    };
  if (value === null) return null;
  const perTrace = aggregation === "avg" || aggregation === "p50" || aggregation === "p95";
  if (!perTrace) return null;
  if (measure === "latency")
    return {
      table: "traces",
      said: `Traces of ${measuredText(value, "ms")} or longer`,
      clause: { minDurationMs: value },
      rql: `duration_ms >= ${value}`,
    };
  if (measure === "ttft")
    return {
      table: "traces",
      said: `Traces with a first token at ${measuredText(value, "ms")} or later`,
      clause: { minTtftMs: value },
      rql: `ttft_ms >= ${value}`,
    };
  if (measure === "cost")
    return {
      table: "traces",
      said: `Traces that cost ${measuredText(value, "usd")} or more`,
      clause: { minCostUsd: value },
      rql: `cost_usd >= ${value}`,
    };
  if (measure === "tokens")
    return {
      table: "traces",
      said: `Traces of ${measuredText(value, "tokens")} tokens or more`,
      clause: { minTokens: value },
      rql: `input_tokens + output_tokens >= ${value}`,
    };
  // Tool calls and steps: the Traces filter has no minimum of them (a follow-up).
  return null;
}

/** The results of the scorer that fail its rule. The Traces filter has no scorer: RQL only. */
function scorerCheck(
  form: MetricForm,
  scorerId: string,
  operator: AlertCondition["operator"],
  threshold: number,
): AlertTraceCheck {
  const scorer = `scorer_id = ${literal(scorerId)}`;
  const { measure } = form.measures[0];
  const value = number(threshold);
  if (measure === "scorer_pass_rate") {
    const passed = operator === "above";
    return {
      table: "scores",
      said: `${passed ? "Passed" : "Failed"} results of the scorer`,
      scope: scorer,
      rql: `passed = ${passed}`,
    };
  }
  if (measure === "scorer_average" && value !== null) {
    const above = operator === "above";
    return {
      table: "scores",
      said: `Results of the scorer ${above ? "over" : "under"} ${measuredText(value, null)}`,
      // The average reads the scores without a verdict (`dashboards/metric-rql.ts`).
      scope: scorer,
      rql: `passed is null and value ${above ? ">" : "<"} ${value}`,
    };
  }
  return { table: "scores", said: EVERY_RESULT, scope: scorer };
}

/** A threshold as an RQL number, or null when it is none. */
function number(value: number): number | null {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function literal(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}
