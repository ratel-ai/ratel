/**
 * The bounds of every RQL query. The compiler and the runner apply them, and `describeRqlSchema`
 * gives them to the agent. Change a value here only: the tests and the description read it from
 * this file.
 */
export const RQL_LIMITS = Object.freeze({
  /** The window of a query that gives none: the last 24 hours before `now`. */
  defaultWindowHours: 24,
  /** The longest window a query of an agent (`run_rql`) can ask for. */
  maxWindowDays: 30,
  /**
   * How much longer than `maxWindowDays` the window of an agent can be, in minutes. An agent works
   * out "30 days ago" before it sends the query, so the window grows until the call arrives. The
   * query reads the whole window: a cut would change the figures.
   */
  agentWindowToleranceMinutes: 10,
  /**
   * The longest window of a console run: a dashboard, Explore or an alert rule reads the range of
   * its page, as the metric form does. The timeout still bounds its cost.
   */
  consoleMaxWindowDays: 372,
  /** The rows of a query that has no LIMIT. */
  defaultLimit: 100,
  /** The most rows a query can give. A larger LIMIT is lowered to this value. */
  maxLimit: 1000,
  /** The longest query text, in characters. The compiler refuses a longer text before the parse. */
  maxTextChars: 4000,
  /**
   * The longest parse of one query text, in milliseconds. The parse runs in a worker thread, and
   * the compiler refuses a text that it does not read in this time (`syntax_error`).
   */
  parseTimeoutMs: 250,
  /**
   * The parse workers of one process. The parses of all projects share them, and nothing waits on
   * the server's thread while a worker parses.
   */
  parseWorkers: 2,
  /**
   * The start time of a parse worker, in milliseconds, as the worker measures it: it loads the
   * parser package and reads its warm-up texts. A longer start is logged as slow. A parse waits
   * this long for a worker that starts, then it parses in the server's process. The worker is not
   * stopped: it takes the next parses when it is ready.
   */
  parseStartMs: 2_000,
  /** A worker that is not ready after this time is stopped, and its start counts as failed. */
  parseStartGiveUpMs: 60_000,
  /**
   * After a failed start, the parses run in the server's process for this time, then a new worker
   * starts. Each failed start in a row doubles the time, up to `parseRestartMaxMs`.
   */
  parseRestartFirstMs: 1_000,
  /** The longest time between two starts of a parse worker that fail. */
  parseRestartMaxMs: 30_000,
  /**
   * The most parses that wait for a worker in one process, all projects together. One more is
   * refused (`rql_busy`). The free workers take the waiting projects in turns.
   */
  parseQueueMax: 64,
  /** The most parses of one project that wait for a worker. One more is refused (`rql_busy`). */
  parseQueuePerProject: 16,
  /** How long a parse waits for a worker before `rql_busy`. */
  parseQueueWaitMs: 2_000,
  /**
   * The parse time, in milliseconds, one project can use in one minute, in one process. Past it,
   * each compile of the project is refused at once with no parse (`rql_busy`), and the error says
   * when to try again.
   */
  parseBudgetMsPerMinute: 15_000,
  /**
   * The most time, in milliseconds, that the parse of all the saved texts of one usage count
   * (`countRqlUsage`) takes. The texts after it are skipped.
   */
  usageParseMs: 1_000,
  /**
   * The most characters of saved texts that one usage count (`countRqlUsage`) parses. The texts
   * after it are skipped.
   */
  usageParseChars: 100_000,
  /** The most output columns of a query. Each column of an expanded `*` counts. */
  maxSelectItems: 50,
  /** The most items of one list (IN, GROUP BY, ORDER BY, function arguments). */
  maxListItems: 100,
  /** The longest output column name (an alias), in characters. */
  maxAliasChars: 64,
  /** The deepest nesting of an expression. */
  maxExpressionDepth: 200,
  /** The longest text of one cell, in characters. A longer cell is cut, and the result is marked truncated. */
  maxCellChars: 2000,
  /** The most bytes of the rows of one result, as JSON. The runner stops there and marks the result truncated. */
  maxResultBytes: 1_000_000,
  /** ClickHouse stops a query that runs longer (`max_execution_time` of the user of RQL). */
  timeoutMs: 10_000,
  /**
   * The queries of an agent (`run_rql`) one project can run at the same time, on their own gate.
   * One more waits for a place, then is refused.
   */
  parallelQueriesPerProject: 2,
  /**
   * The console queries one project can run at the same time, on their own gate: the metric
   * widgets of a dashboard, Explore, an alert preview, `get_dashboard` and `query_monitoring`.
   */
  parallelConsoleQueriesPerProject: 4,
  /** The alert queries one project can run at the same time, on their own gate. */
  parallelAlertQueriesPerProject: 1,
  /** How long a query waits for a place of its project before `rql_busy`. */
  gateWaitMs: 5_000,
  /**
   * The queries one organization can run at the same time, on all its projects and
   * on the console and `run_rql` together. One more waits for a place.
   */
  parallelQueriesPerOrganization: 6,
  /**
   * The alert queries one organization can run at the same time, in places of
   * their own: the console of an organization never takes the place of its alert rules.
   */
  parallelAlertQueriesPerOrganization: 1,
  /**
   * How long a query waits for a place of RQL (`RQL_PARALLEL_QUERIES` in the process) before
   * `rql_busy`. One organization never holds every place: at least one place stays for the other organizations, and the waiting
   * organizations take the free places in turns. A wait can still end in `rql_busy` when every
   * place is held for longer than this time.
   */
  poolWaitMs: 5_000,
  /**
   * The timeout of an alert rule's query. Alert queries take a gate of their own, one per project
   * at a time, so a dashboard never makes a rule fail, and a slow rule holds its tick for this long.
   */
  alertTimeoutMs: 2_000,
});

export type RqlLimits = typeof RQL_LIMITS;
