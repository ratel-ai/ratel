import type { ParseResult } from "./ast";
import type { RqlTableName, RqlType } from "./catalog";
import { type CheckedSelect, checkQuery } from "./check";
import { type RqlContentAccess, refuseWithheldContent } from "./content-access";
import { RqlCompileError, type RqlError } from "./errors";
import { guardText } from "./guard";
import { RQL_LIMITS } from "./limits";
import type { RqlPageFilter } from "./page-filter";
import type { RqlPropertyCheck } from "./properties";
import { type RqlWindow, resolveWindow } from "./window";

export interface RqlCompileOptions {
  /** The time the query runs at: the end of the default window. */
  now: Date;
  /**
   * What the query may read of captured text (`content-access.ts`). Each caller says it: there is no
   * default, and a call that names none reads no captured text.
   */
  content: RqlContentAccess;
  /** The window the caller asks for. The default is the last `defaultWindowHours` before `now`. */
  window?: RqlWindow;
  /** The filter of the page the query runs under: rows whose trace matches (`page-filter.ts`). */
  filter?: RqlPageFilter;
  /**
   * A run of the console (a dashboard, Explore, an alert rule): the window can be up to
   * `consoleMaxWindowDays`. Without it, up to `maxWindowDays` and `agentWindowToleranceMinutes`, as
   * `run_rql` gives an agent.
   */
  console?: boolean;
  /**
   * The trace properties of the project (`properties.ts`): a query reads `properties['name']` only
   * for an indexed name. The caller reads them; the compiler has no database. Absent: none.
   * `"any"`: a check of the shape alone, with no project, where every name reads.
   */
  properties?: RqlPropertyCheck;
  /**
   * The project whose parse time the compile uses (`parseBudgetMsPerMinute`). Absent: a check
   * with no project, which shares one budget with the other checks with no project.
   */
  project?: string;
}

/** The checked query: the executor prints its SQL from it (`dialect/clickhouse.ts`). */
export interface RqlCheckedQuery {
  select: CheckedSelect;
  /** The window the query runs in, resolved. */
  window: RqlWindow;
  filter: RqlPageFilter;
  /** The reader has no content access: an error type reads as a code (`error-code.ts`). */
  errorCodesOnly: boolean;
}

export type RqlCompileResult =
  | {
      ok: true;
      /** The checked query: the executor prints its SQL from it. */
      query: RqlCheckedQuery;
      /** The name and the type of each output column, in the order of `c1`, `c2`... */
      columns: { name: string; type: RqlType }[];
      table: RqlTableName;
      window: { from: string; to: string };
      /** The most rows the query gives: its LIMIT, lowered to `maxLimit`. */
      limit: number;
      /**
       * The limit is the query's own LIMIT under `maxLimit`, not a cap of Ratel (the default, or
       * `maxLimit`): rows past it are no cut of the result.
       */
      ownLimit: boolean;
      /**
       * The query gives one row at most: no GROUP BY, and each column an aggregate. What an alert
       * compares needs it. HAVING can still keep no row.
       */
      oneRow: boolean;
    }
  | { ok: false; error: RqlError };

/** Compiles query text with a parser: parse, then check. Never rejects on a query. */
export async function compileQuery(
  text: string,
  parse: (text: string) => Promise<ParseResult>,
  options: RqlCompileOptions,
): Promise<RqlCompileResult> {
  try {
    if (text.trim() === "") {
      return {
        ok: false,
        error: {
          code: "empty_query",
          message: "The query is empty.",
          fix: "Write one SELECT statement, for example: select count(*) from traces.",
        },
      };
    }
    guardText(text);
    const window = resolveWindow(
      options.now,
      options.window,
      options.console ? RQL_LIMITS.consoleMaxWindowDays : RQL_LIMITS.maxWindowDays,
      options.console ? 0 : RQL_LIMITS.agentWindowToleranceMinutes,
    );
    const parsed = await parse(text);
    guardDepth(parsed);
    const select = checkQuery(parsed, options.properties);
    refuseWithheldContent(select, options.properties, options.content);
    const limit = Math.min(select.limit ?? RQL_LIMITS.defaultLimit, RQL_LIMITS.maxLimit);
    return {
      ok: true,
      query: {
        select,
        window,
        filter: options.filter ?? {},
        errorCodesOnly: options.content !== "allowed",
      },
      columns: select.items.map((item) => ({ name: item.name, type: item.type })),
      table: select.table.name,
      window: { from: window.from.toISOString(), to: window.to.toISOString() },
      limit,
      // A LIMIT of maxLimit or more is the cap itself: the metric form writes it to read all rows.
      ownLimit: select.limit !== undefined && select.limit < RQL_LIMITS.maxLimit,
      oneRow:
        select.groupBy.length === 0 &&
        !select.distinct &&
        select.items.every(({ expr }) => expr.aggregate),
    };
  } catch (error) {
    if (error instanceof RqlCompileError) return { ok: false, error: error.error };
    // A tree deeper than the stack: refused as the depth check refuses it.
    if (error instanceof RangeError && /call stack/i.test(error.message))
      return { ok: false, error: tooDeep() };
    throw error;
  }
}

/** Refuses a parsed tree deeper than `maxExpressionDepth`, with no recursion. */
function guardDepth(parsed: ParseResult): void {
  if (!parsed.ok) return;
  const stack: { node: unknown; depth: number }[] = [{ node: parsed.statements, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop() as { node: unknown; depth: number };
    if (depth > RQL_LIMITS.maxExpressionDepth) throw new RqlCompileError(tooDeep());
    if (node === null || typeof node !== "object") continue;
    const nested = Array.isArray(node) ? depth : depth + 1;
    for (const [key, value] of Object.entries(node)) {
      if (key !== "at" && value !== null && typeof value === "object") {
        stack.push({ node: value, depth: nested });
      }
    }
  }
}

function tooDeep(): RqlError {
  return {
    code: "syntax_error",
    message: `The query nests expressions more than ${RQL_LIMITS.maxExpressionDepth} levels deep.`,
    fix: "Write a flatter expression: fewer NOT, parentheses or operators in a chain.",
  };
}
