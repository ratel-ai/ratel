import type { ClickHouseClient } from "@clickhouse/client";
import { type ClickHouseSettings, openClickHouse } from "@/lib/platform/clickhouse/client";
import {
  cleanClickHouseError,
  RQL_PROJECT_KEY_SETTING,
  RQL_PROJECT_SETTING,
  rqlProjectKey,
  rqlSecrets,
} from "../clickhouse/access";
import { RQL_CLICKHOUSE_DATABASE } from "../clickhouse/migrate";
import {
  clickHouseErrorKind,
  clickHouseParams,
  cutCellsClickHouseSql,
  decodeClickHouseRow,
  printClickHouse,
} from "../domain/dialect/clickhouse";
import { readRowBytes } from "../domain/result";
import {
  type RqlExecution,
  type RqlExecutor,
  RqlQueryError,
  RqlSetupError,
} from "../ports/executor";

/**
 * The `RqlExecutor` over ClickHouse: it prints the checked query with the ClickHouse printer (it
 * never reads the Postgres `sql`), cuts its cells in the database, and runs it as the user of RQL
 * (`clickhouse/access.ts`) with the project and its key as the two settings that user can send.
 * The profile of that user fixes the rest: read-only, the timeout, the result cap and the
 * settings of the printer. A query that names another project in a SETTINGS clause of its own
 * sees no row: its key does not match.
 *
 * The rows come as a stream. The adapter decodes each row (`decodeClickHouseRow`) and stops
 * reading once the rows pass `maxBytes`: it then cancels the query, so the server stops too. The
 * stream gives the rows in small chunks, so the rows held stay near `maxBytes`, under
 * `maxHeldBytes`. The run's `timeoutMs` aborts the request; the profile's `max_execution_time`
 * stops the query on the server at the same time.
 *
 * Errors: a ClickHouse error becomes an `RqlQueryError` of its kind (timeout, permission, read
 * only, or failed). A login or connection failure is an `RqlSetupError`: RQL is not set up.
 * ClickHouse can print the text of a row policy in an error, and that text holds the secret of the
 * project keys: so no error leaves here as ClickHouse wrote it. Its message is cleaned of each
 * secret (`cleanClickHouseError`), and the cleaned error, never the original, is the cause of
 * what is thrown. The answer of `run_rql`, a page, the shadow log and a log line see only that.
 */

/** ClickHouse error codes of a login or of a user that is not set up. */
const SETUP_CODES: ReadonlySet<string> = new Set([
  "192", // UNKNOWN_USER
  "516", // AUTHENTICATION_FAILED
  "194", // REQUIRED_PASSWORD
  "195", // IP_ADDRESS_NOT_ALLOWED
]);

/** Errors of the connection itself: the server is not there. */
const CONNECTION_ERRORS = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET|socket hang up/i;

export interface ClickHouseRqlExecutorOptions {
  /** A client logged in as the user of RQL. */
  client: Pick<ClickHouseClient, "query">;
  /** The password of the user of RQL: the project keys come from it. */
  password: string;
  /** The database of the views; `rql` unless a test has its own. */
  database?: string;
}

export function createClickHouseRqlExecutor({
  client,
  password,
  database = RQL_CLICKHOUSE_DATABASE,
}: ClickHouseRqlExecutorOptions): RqlExecutor {
  return {
    async execute(run) {
      if (!run.checked) {
        throw new Error("a ClickHouse run needs the checked query (RqlExecution.checked)");
      }
      const printed = printClickHouse(run.checked.query, run.checked.limit, { database });
      const sql = cutCellsClickHouseSql(printed.sql, run.checked.columns);
      const abort = new AbortController();
      let timedOut = false;
      const timer = setTimeout(
        () => {
          timedOut = true;
          abort.abort();
        },
        Math.max(1, run.timeoutMs),
      );
      try {
        const result = await client.query({
          query: sql,
          query_params: clickHouseParams(printed.params),
          format: "JSONCompactEachRow",
          abort_signal: abort.signal,
          clickhouse_settings: {
            [RQL_PROJECT_SETTING]: run.projectId,
            [RQL_PROJECT_KEY_SETTING]: rqlProjectKey(password, run.projectId),
          } as Record<string, string>,
        });
        return await readRows(result, run, () => abort.abort());
      } catch (error) {
        const clean = cleanClickHouseError(error, rqlSecrets(password, run.projectId));
        if (timedOut) {
          throw new RqlQueryError(
            "timeout",
            `The query ran longer than ${run.timeoutMs} ms.`,
            clean,
          );
        }
        throw toRqlError(clean);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

interface RowStream {
  stream(): AsyncIterable<{ json<T>(): T }[]>;
  close(): void;
}

/** Reads the rows until the stream ends or they pass `maxBytes`; then it cancels the query. */
async function readRows(
  result: RowStream,
  run: RqlExecution,
  cancel: () => void,
): Promise<unknown[][]> {
  const columns = run.checked?.columns ?? [];
  const rows: unknown[][] = [];
  let bytes = 0;
  for await (const chunk of result.stream()) {
    for (const raw of chunk) {
      const row = decodeClickHouseRow(raw.json<unknown[]>(), columns);
      rows.push(row);
      bytes += readRowBytes(row);
      if (bytes > run.maxBytes) {
        result.close();
        cancel();
        return rows;
      }
    }
  }
  return rows;
}

/** The error of the runner for a ClickHouse or connection error. */
function toRqlError(error: Error): Error {
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  const message = error instanceof Error ? error.message : String(error);
  if (SETUP_CODES.has(code) || CONNECTION_ERRORS.test(message) || CONNECTION_ERRORS.test(code)) {
    return new RqlSetupError(error);
  }
  return new RqlQueryError(clickHouseErrorKind(error), message, error);
}

/**
 * A client logged in as the user of RQL, on the views database, or null when this deployment has
 * no ClickHouse or no RQL password. The caller closes it.
 */
export async function openRqlClickHouse(
  settings: ClickHouseSettings,
): Promise<ClickHouseClient | null> {
  if (!settings.url || !settings.rqlPassword) return null;
  return openClickHouse(
    { ...settings, user: settings.rqlUser, password: settings.rqlPassword },
    { database: RQL_CLICKHOUSE_DATABASE },
  );
}
