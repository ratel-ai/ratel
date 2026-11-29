import { readRowBytes } from "../domain/result";
import {
  RqlBusyError,
  type RqlExecution,
  type RqlExecutor,
  RqlSetupError,
} from "../ports/executor";

/**
 * The `RqlExecutor` over a node-postgres pool (the RQL pool of `platform/db/rql-pool.ts`). One
 * connection per run, one transaction per connection: `BEGIN READ ONLY`, the project and the
 * timeout with `SET LOCAL`, `SET LOCAL ROLE ratel_rql`, the query through a cursor, then
 * `ROLLBACK`: a run never commits. The settings are statements of the runner, never a function
 * call: they work where the role cannot run `set_config` (the RQL README, "The login of RQL").
 * The timeout counts from the connection, so the wait for one takes no time of the query.
 *
 * The cursor gives the rows in batches. The size of a batch is what fits between the rows held
 * and `maxHeldBytes`, by the most bytes one row can take (`maxRowBytes`), and the adapter stops
 * reading once the rows pass `maxBytes`: the rows of one query never fill the memory of the server.
 *
 * After the rollback the adapter frees every session lock of the connection, so nothing of a run
 * stays on a connection that goes back to the pool.
 */

/** The role of migration 0057_rql_views: USAGE on the schema `rql` and SELECT on its views only. */
export const RQL_ROLE = "ratel_rql";

/** The transaction setting the `rql` views filter on. */
export const RQL_PROJECT_SETTING = "rql.project_id";

/** The cursor of a run: it lives inside the transaction, and the rollback closes it. */
const CURSOR = "rql_rows";

/** The most rows of one FETCH. Wide rows come in smaller batches (`maxRowBytes`). */
export const FETCH_ROWS = 100;

/** A project id is a UUID: the only text the adapter writes into a statement of its own. */
const PROJECT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The message of `pg-pool` when no connection came free within `connectionTimeoutMillis`. */
const CONNECT_TIMEOUT = /timeout exceeded when trying to connect/i;

/** What the adapter needs of a pool; `pg.Pool` has it. */
export interface RqlPool {
  connect(): Promise<RqlPoolClient>;
}

export interface RqlPoolClient {
  query(query: {
    text: string;
    values?: unknown[];
    rowMode?: "array";
  }): Promise<{ rows: unknown[] }>;
  /** A truthy argument destroys the connection instead of returning it to the pool. */
  release(destroy?: boolean | Error): void;
}

export function createPgRqlExecutor(pool: RqlPool): RqlExecutor {
  return {
    async execute(run) {
      // The pool bounds this wait (its connect timeout). The timeout of the query starts after it.
      const client = await pool.connect().catch((error: unknown) => {
        if (error instanceof Error && CONNECT_TIMEOUT.test(error.message)) {
          throw new RqlBusyError(error);
        }
        throw new RqlSetupError(error);
      });
      const started = Date.now();
      try {
        await setUp(client, run);
        await client.query({
          text: `declare ${CURSOR} no scroll cursor for ${run.sql}`,
          values: [...run.params],
        });
        return await readRows(client, run, started);
      } finally {
        client.release(await rollBack(client));
      }
    },
  };
}

/** The SQLSTATE of a statement Postgres stopped on its timeout, as the runner maps it. */
const QUERY_CANCELED = "57014";

/**
 * FETCH until the cursor ends, or until the rows pass `maxBytes`. Each batch is small enough that
 * the rows held stay under `maxHeldBytes` even when every row of it is the widest the query can
 * give. Postgres times each FETCH on its own, so before each one the timeout is set to what is
 * left of the run's `timeoutMs`: the whole read stops at the timeout, as one plain query would.
 */
async function readRows(
  client: RqlPoolClient,
  { maxBytes, maxRowBytes, maxHeldBytes, timeoutMs }: RqlExecution,
  started: number,
): Promise<unknown[][]> {
  const rows: unknown[][] = [];
  let bytes = 0;
  for (;;) {
    const left = timeoutMs - (Date.now() - started);
    if (left <= 0)
      throw Object.assign(new Error("canceling statement due to statement timeout"), {
        code: QUERY_CANCELED,
      });
    await client.query({ text: timeoutStatement(left) });
    const count = Math.max(
      1,
      Math.min(FETCH_ROWS, Math.floor((maxHeldBytes - bytes) / Math.max(1, maxRowBytes))),
    );
    const batch = (await client.query({ text: `fetch ${count} from ${CURSOR}`, rowMode: "array" }))
      .rows as unknown[][];
    for (const row of batch) {
      rows.push(row);
      bytes += readRowBytes(row);
    }
    if (bytes > maxBytes || batch.length < count) return rows;
  }
}

/**
 * Opens the transaction of a run. The project and the timeout are set before the role: they are
 * plain `SET LOCAL` statements with no bound value, so the project id must be a UUID (or empty,
 * which gives no row).
 */
async function setUp(client: RqlPoolClient, run: RqlExecution): Promise<void> {
  try {
    if (run.projectId !== "" && !PROJECT_ID.test(run.projectId)) {
      throw new Error("the project id of an RQL run is not a UUID");
    }
    await client.query({ text: "begin read only" });
    await client.query({ text: `set local ${RQL_PROJECT_SETTING} = '${run.projectId}'` });
    await client.query({ text: timeoutStatement(run.timeoutMs) });
    await client.query({ text: `set local role ${RQL_ROLE}` });
  } catch (error) {
    throw new RqlSetupError(error);
  }
}

/** The local `statement_timeout`, in whole milliseconds: never 0, which is no timeout. */
function timeoutStatement(ms: number): string {
  return `set local statement_timeout = ${Math.max(1, Math.ceil(ms))}`;
}

/**
 * Ends the transaction and frees the session locks of the connection: a rollback keeps them. A
 * connection that cannot do both is destroyed, not reused.
 */
async function rollBack(client: RqlPoolClient): Promise<Error | undefined> {
  try {
    await client.query({ text: "rollback" });
    await client.query({ text: "select pg_advisory_unlock_all()" });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}
