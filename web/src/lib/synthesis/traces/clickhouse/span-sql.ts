import { REPORTED_OUTCOME_KEYS, REPORTED_OUTCOME_WORDS } from "@/lib/ingest/otlp/reported-outcome";
import { and, type ChSql, ch, join, raw } from "@/lib/platform/clickhouse/read-sql";
import { FAILED_RUN_OUTCOMES } from "@/lib/readings/trace-signals/signals/run-outcome";
import {
  AGENT_DIMENSIONS,
  type AgentDimension,
  type AgentDimensionFilters,
} from "../agent-dimensions";

/**
 * The span expressions of the trace reads in ClickHouse, each the twin of its Postgres one
 * (`query-text.ts`, `run-status-sql.ts`, `span-dimensions.ts`). They read the columns of the
 * `spans` table by their bare names. `attributes` is a `Map(String, String)` that holds a string
 * value as is and another as its JSON text, as `->>` reads it in Postgres.
 */

/** A span attribute, NULL when the span has none (`attributes ->> key`). */
export function attr(key: string): ChSql {
  return ch`if(mapContains(attributes, ${key}), attributes[${key}], NULL)`;
}

/** Case-insensitive substring match (`containsText`, `ilike '%value%'`). */
export function containsText(column: ChSql, value: string): ChSql {
  return ch`positionCaseInsensitiveUTF8(${column}, ${value}) > 0`;
}

export const toolName = attr("gen_ai.tool.name");
export const environment = ch`coalesce(${attr("deployment.environment.name")}, ${attr("deployment.environment")})`;

/** `rootFailedSql`: an error status, a failed `ratel.run.outcome`, or a failed reported outcome. */
export function rootFailed(): ChSql {
  const outcome = ch`lower(trimBoth(${attr("ratel.run.outcome")}))`;
  const failed = [...FAILED_RUN_OUTCOMES];
  return ch`(status_code = 2 OR coalesce(${outcome} IN ${failed}, false) OR coalesce(${reportedOutcome()} = 'failed', false))`;
}

/** `reportedOutcomeOf` over a span's attributes: 'completed', 'failed', 'stopped' or NULL. */
function reportedOutcome(): ChSql {
  const byKey = REPORTED_OUTCOME_KEYS.map((key) => {
    const value = ch`lower(trimBoth(${attr(key)}))`;
    const whens = [...REPORTED_OUTCOME_WORDS].map(
      ([word, outcome]) => ch`WHEN ${word} THEN ${outcome}`,
    );
    return ch`(CASE ${value} ${join(whens, " ")} ELSE NULL END)`;
  });
  return ch`coalesce(${join(byKey, ", ")})`;
}

/**
 * `lastModelCallFailedSql`, in a query grouped by trace: whether the latest-starting `llm_call`
 * span ended with an error status. False when the trace made none.
 */
export function lastModelCallFailed(): ChSql {
  return raw(
    "toBool(argMaxIf(status_code = 2, tuple(started_at, span_id), span_class = 'llm_call'))",
  );
}

/**
 * The value of an expression on the trace's representative span, in a query grouped by trace: its
 * first root, else its first span (by start, then span id). A tuple keeps a NULL value: an
 * aggregate skips the rows whose argument is NULL.
 */
export function representative(expression: ChSql): ChSql {
  return ch`if(countIf(parent_span_id IS NULL) > 0,
    tupleElement(argMinIf(tuple(${expression}), tuple(started_at, span_id), parent_span_id IS NULL), 1),
    tupleElement(argMin(tuple(${expression}), tuple(started_at, span_id)), 1))`;
}

/** `rolledUpToolName`: `Bash:git` reads `Bash`; an MCP tool keeps its whole name. */
export function rolledUpToolName(): ChSql {
  return ch`if(${attr("ratel.tool.command")} IS NOT NULL AND nullIf(trimBoth(${attr("ratel.tool.base_name")}), '') IS NOT NULL, ${attr("ratel.tool.base_name")}, ${toolName})`;
}

/** `durationWithoutHumanWait`: the duration less `ratel.wait.human_ms`, never below 0. */
export function durationWithoutHumanWait(): ChSql {
  const wait = attr("ratel.wait.human_ms");
  return ch`greatest(0, duration_ms - if(match(coalesce(${wait}, ''), '^[0-9]+([.][0-9]+)?$'), toFloat64OrZero(coalesce(${wait}, '')), 0))`;
}

/** The run attributes a dimension reads from the root of the span's trace (AOBS-7). */
const RUN_ATTRIBUTE: Partial<Record<AgentDimension, string>> = {
  task: "ratel.run.task",
  repo: "ratel.run.repo",
};

/** The span's own value of a dimension that is no run attribute. */
function spanDimension(dimension: AgentDimension): ChSql {
  switch (dimension) {
    case "server":
      return ch`coalesce(nullIf(trimBoth(${attr("mcp.server.name")}), ''), nullIf(extract(${toolName}, '^mcp__(.+?)__.'), ''))`;
    case "command":
      return attr("ratel.tool.command");
    case "skill":
      return attr("ratel.skill.name");
    case "agent":
      return attr("gen_ai.agent.name");
    case "chat":
      return attr("gen_ai.conversation.id");
    default:
      throw new Error(`${dimension} is a run attribute`);
  }
}

/**
 * The trace ids whose first root span has the run attribute `key` (`runAttribute` in
 * `span-dimensions.ts`), with its value as `run_value`.
 */
export function runRoots(projectId: string, key: string): ChSql {
  return ch`SELECT trace_id, tupleElement(argMin(tuple(${attr(key)}), tuple(started_at, span_id)), 1) AS run_value
    FROM spans FINAL
    WHERE project_id = ${projectId} AND parent_span_id IS NULL
    GROUP BY trace_id`;
}

/**
 * The value of a dimension on a span. A run attribute reads `run_value`, which the query joins
 * from `runRoots` (`dimensionSource`).
 */
export function agentDimensionExpression(dimension: AgentDimension): ChSql {
  return RUN_ATTRIBUTE[dimension] ? raw("run_value") : spanDimension(dimension);
}

/** The run attribute a dimension reads from the root span, if it is one. */
export function runAttributeOf(dimension: AgentDimension): string | undefined {
  return RUN_ATTRIBUTE[dimension];
}

/** `agentDimensionFilter`: the spans whose dimensions equal the given values. */
export function agentDimensionFilter(
  projectId: string,
  filters: AgentDimensionFilters,
): ChSql | undefined {
  return and(
    ...AGENT_DIMENSIONS.map((dimension) => {
      const value = filters[dimension];
      if (!value) return undefined;
      const key = RUN_ATTRIBUTE[dimension];
      return key
        ? ch`trace_id IN (SELECT trace_id FROM (${runRoots(projectId, key)}) WHERE run_value = ${value})`
        : ch`${spanDimension(dimension)} = ${value}`;
    }),
  );
}
