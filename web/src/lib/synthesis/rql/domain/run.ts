import type { RqlExecutor } from "../ports/executor";
import { RqlQueryError, RqlSetupError } from "../ports/executor";
import type { RqlType } from "./catalog";
import type { RqlCompileResult } from "./compile";
import type { RqlGate, RqlPlaces } from "./gate";
import { RQL_LIMITS } from "./limits";
import { shapeRows } from "./result";

/**
 * Runs a compiled query on the executor: the gate of the project first, then a place of RQL
 * (`RqlPlaces`: the organizations take them in turns), then one row more than the limit, so a
 * result that a cap of Ratel cut (the default limit, or `maxLimit`, which a LIMIT of that size or
 * more reads as) is marked `truncated`. Rows past the query's own LIMIT under `maxLimit` are no
 * cut: it asked for that many. The rows are cut to the cell and byte caps of `RQL_LIMITS`
 * (`result.ts`), and a cut marks the result `truncated` too. The database cuts each long cell
 * first, and the executor stops reading past `maxResultBytes`. Database errors become RQL errors
 * with a code, a message and a fix, as the compiler's errors.
 */

export type RqlCompiled = Extract<RqlCompileResult, { ok: true }>;

export type RqlRunErrorCode =
  | "rql_busy"
  | "rql_timeout"
  | "rql_permission_denied"
  | "rql_read_only"
  | "rql_unavailable"
  | "rql_query_failed";

export interface RqlRunError {
  code: RqlRunErrorCode;
  message: string;
  fix: string;
}

/**
 * `rows` are arrays in the order of `columns`. An integer or a number is a JS number, a boolean
 * is true or false, a timestamp is an ISO 8601 string, a list is an array, `attributes` is the
 * JSON object.
 */
export type RqlRunResult =
  | {
      ok: true;
      columns: { name: string; type: RqlType }[];
      rows: unknown[][];
      /**
       * A cap of Ratel cut the result: the query had more rows than the default limit or
       * `maxLimit`, a cell was cut to `maxCellChars`, or the rows stopped at `maxResultBytes`.
       */
      truncated: boolean;
    }
  | { ok: false; error: RqlRunError };

export interface RqlRunContext {
  projectId: string;
  /** The organization of the project: the owner of its places of the pool. */
  organizationId: string;
  /** An alert rule's query: it takes a place of the alert kind. */
  alert?: boolean;
  executor: RqlExecutor;
  gate: RqlGate;
  places: RqlPlaces;
  timeoutMs: number;
}

export async function executeCompiled(
  compiled: RqlCompiled,
  context: RqlRunContext,
): Promise<RqlRunResult> {
  const leave = context.gate.enter(context.projectId);
  if (!leave) return { ok: false, error: busyError() };
  let free: (() => void) | undefined;
  try {
    free = await context.places.wait(
      {
        organizationId: context.organizationId,
        projectId: context.projectId,
        ...(context.alert ? { alert: true } : {}),
      },
      RQL_LIMITS.poolWaitMs,
    );
    if (!free) return { ok: false, error: poolBusyError() };
    const rows = await context.executor.execute({
      projectId: context.projectId,
      query: compiled.query,
      columns: compiled.columns,
      limit: compiled.limit + 1,
      timeoutMs: context.timeoutMs,
      maxBytes: RQL_LIMITS.maxResultBytes,
    });
    const shaped = shapeRows(
      rows,
      compiled.columns.map(({ type }) => type),
      { limit: compiled.limit, capped: !compiled.ownLimit },
    );
    return { ok: true, columns: compiled.columns, ...shaped };
  } catch (error) {
    const mapped = runError(error, context.timeoutMs);
    if (!mapped) throw error;
    return { ok: false, error: mapped };
  } finally {
    free?.();
    leave();
  }
}

/** The error of a run that got no place in its wait. */
function poolBusyError(): RqlRunError {
  return {
    code: "rql_busy",
    message: "Every RQL place of this server, or every place of this organization, is in use.",
    fix: "Wait a few seconds, then run the query again.",
  };
}

/** The error of a project that runs its most queries already: `max` is the cap of the gate it asked. */
export function busyError(max: number = RQL_LIMITS.parallelQueriesPerProject): RqlRunError {
  return {
    code: "rql_busy",
    message: `This project already runs ${max} ${max === 1 ? "query" : "queries"} at the same time.`,
    fix: "Wait until one of them ends, then run the query again.",
  };
}

/** The RQL error of a database error, or `undefined` for an error that is not one (a bug). */
function runError(error: unknown, timeoutMs: number): RqlRunError | undefined {
  if (error instanceof RqlSetupError) {
    return {
      code: "rql_unavailable",
      message:
        "RQL is not set up on ClickHouse: CLICKHOUSE_RQL_PASSWORD is not set, or the user of RQL could not log in.",
      fix: "Ask the operator to set CLICKHOUSE_RQL_PASSWORD (docker-compose.yml sets it) and to restart the server: the ClickHouse migration creates the user of RQL with it (the RQL README, Setup).",
    };
  }
  if (!(error instanceof RqlQueryError)) return undefined;
  if (error.kind === "timeout") {
    return {
      code: "rql_timeout",
      message: `The query ran longer than ${timeoutMs / 1000} seconds and was stopped.`,
      fix: "Read less: give a shorter window, add a WHERE filter, or group by fewer columns.",
    };
  }
  if (error.kind === "permission") {
    return {
      code: "rql_permission_denied",
      message: "The query read something outside the rql views.",
      fix: "Read only the tables events, traces, scores, sessions and users.",
    };
  }
  if (error.kind === "read_only") {
    return {
      code: "rql_read_only",
      message: "RQL is read-only: the query tried to write.",
      fix: "Write one SELECT statement.",
    };
  }
  return {
    code: "rql_query_failed",
    message: `The database refused the query: ${error.message}`,
    fix: "Change the query as the message says, or call describe_rql_schema for the columns and functions.",
  };
}
