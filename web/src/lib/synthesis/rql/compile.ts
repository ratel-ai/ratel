import { parseWithin, pgsqlAstParser, warmParser } from "./adapters/pgsql-ast-parser";
import type { ParsedStatement } from "./domain/ast";
import { compileQuery, type RqlCompileOptions, type RqlCompileResult } from "./domain/compile";
import { passesGuard } from "./domain/guard";
import { RQL_LIMITS } from "./domain/limits";
import { type RqlCompletionUsage, savedQueryUsage } from "./domain/usage";

/**
 * The entry point of RQL: query text to Postgres SQL with bound parameters, or to an error with
 * a fix. No database access. `describeRqlSchema` describes the same catalog.
 */

export type { RqlTableName, RqlType } from "./domain/catalog";
export { RQL_VERSION } from "./domain/catalog";
export type { RqlCompileOptions, RqlCompileResult } from "./domain/compile";
export type { RqlSchemaDescription } from "./domain/describe";
export { describeRqlSchema } from "./domain/describe";
export type { RqlError, RqlErrorCode } from "./domain/errors";
export { RQL_LIMITS } from "./domain/limits";
export type { RqlPageFilter } from "./domain/page-filter";
export type { RqlProperties, RqlPropertyCheck } from "./domain/properties";
export type { RqlCompiled } from "./domain/run";
export type { RqlCompletionUsage } from "./domain/usage";
export { NO_USAGE } from "./domain/usage";
export type { RqlWindow } from "./domain/window";

/** Compiles one RQL query with the `pgsql-ast-parser` adapter. */
export function compileRql(text: string, options: RqlCompileOptions): RqlCompileResult {
  return compileQuery(text, (query) => pgsqlAstParser.parse(query), options);
}

/**
 * The names the saved RQL texts use, alone and two together, read with the compiler's parser. A
 * text that the guard refuses is skipped, as a text that does not parse: no text reaches the
 * parser without the guard. Each parse has `RQL_LIMITS.parseTimeoutMs`, and all of them together
 * `RQL_LIMITS.usageParseMs` and `RQL_LIMITS.usageParseChars` characters; the texts after that are
 * skipped.
 */
export function countRqlUsage(
  texts: readonly string[],
): Pick<RqlCompletionUsage, "uses" | "together"> {
  warmParser();
  const until = performance.now() + RQL_LIMITS.usageParseMs;
  const statements: ParsedStatement[][] = [];
  let chars = 0;
  for (const text of texts) {
    const left = until - performance.now();
    if (left <= 0) break;
    // The guard refuses a longer text: it is never parsed, and it takes no place.
    if (text.length > RQL_LIMITS.maxTextChars) continue;
    chars += text.length;
    if (chars > RQL_LIMITS.usageParseChars) break;
    if (!passesGuard(text)) continue;
    const parsed = parseWithin(text, Math.min(left, RQL_LIMITS.parseTimeoutMs));
    if (parsed.ok) statements.push(parsed.statements);
  }
  return savedQueryUsage(statements);
}
