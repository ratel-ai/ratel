/**
 * Runs a checked RQL query for one project on the read-only path: the executor prints its SQL
 * (`domain/dialect/`), runs it as the user of RQL with the project, and gives the rows as arrays,
 * in the order of the output columns.
 *
 * An error before the query runs (the login, the connection, a missing setting) is thrown as an
 * `RqlSetupError`, so the runner can tell "RQL is not set up" from "this query failed". A query
 * the engine refused is an `RqlQueryError` of its kind. The executor stops reading rows once their
 * size (`readRowBytes`) passes `maxBytes`: the rows it gives then are enough for the runner to see
 * the byte cap and mark the result truncated.
 */
import type { RqlType } from "../domain/catalog";
import type { RqlCheckedQuery } from "../domain/compile";

export interface RqlExecutor {
  execute(run: RqlExecution): Promise<unknown[][]>;
}

export interface RqlExecution {
  projectId: string;
  /** The checked query: the executor prints its SQL from it, with its own cell cut. */
  query: RqlCheckedQuery;
  columns: readonly { name: string; type: RqlType }[];
  /** The LIMIT to print: one row more than the result's limit. */
  limit: number;
  timeoutMs: number;
  /** The executor reads no more rows once the rows it holds pass this size. */
  maxBytes: number;
}

/** RQL is not set up: a setting is missing, or the login or the connection of its user failed. */
export class RqlSetupError extends Error {
  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "RqlSetupError";
  }
}

/** A query the engine refused, in the words of RQL: the runner names the error by its kind. */
export class RqlQueryError extends Error {
  constructor(
    readonly kind: "timeout" | "permission" | "read_only" | "failed",
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "RqlQueryError";
  }
}
