import type { RqlType } from "./catalog";
import { RQL_LIMITS } from "./limits";

/**
 * The bounds of a result: a cell longer than `maxCellChars` is cut, and the rows stop before
 * their JSON passes `maxResultBytes`. Each cut marks the result truncated. The cut is made twice:
 * in the database, before a cell is sent (`cutCellsSql`), and here, for an executor that did not.
 * The executor counts the rows it reads with `readRowBytes`, and stops reading at the cap.
 */

export interface ShapedRows {
  rows: unknown[][];
  /** A cell was cut, or a row was left out. */
  truncated: boolean;
}

/**
 * The first `limit` rows, typed, cut to the cell cap and to the byte cap. Rows past `limit` mark
 * the result truncated only when the limit is `capped`: a cap of Ratel, not the query's own LIMIT.
 */
export function shapeRows(
  raw: readonly unknown[][],
  types: readonly (RqlType | undefined)[],
  { limit, capped }: { limit: number; capped: boolean },
): ShapedRows {
  const rows: unknown[][] = [];
  // The executor stops reading once the rows pass the cap as it measures them, before typing: rows
  // past that measure mean it stopped, even when they fit the cap once typed.
  const read = raw.reduce((sum, row) => sum + readRowBytes(row), 0);
  let truncated = (capped && raw.length > limit) || read > RQL_LIMITS.maxResultBytes;
  let bytes = 2; // the brackets of the JSON array
  for (const rawRow of raw.slice(0, limit)) {
    const cut = cutRow(rawRow.map((value, i) => normalizeValue(value, types[i])));
    const size = rowBytes(cut.row);
    if (bytes + size > RQL_LIMITS.maxResultBytes) {
      truncated = true;
      break;
    }
    bytes += size;
    rows.push(cut.row);
    truncated ||= cut.cut;
  }
  return { rows, truncated };
}

/** The bytes of a row as the executor read it, as JSON: what the executor counts and holds. */
export function readRowBytes(row: readonly unknown[]): number {
  return rowBytes(row);
}

/** The types whose cells have no bound of their own: a text, a list, a JSON object. */
const LONG_TYPES: ReadonlySet<RqlType> = new Set(["text", "text_list", "attributes", "properties"]);

/** One character more than the cap: the runner still sees that the cell was cut. */
const SQL_CELL_CHARS = RQL_LIMITS.maxCellChars + 1;

/**
 * The compiled SQL with each long cell cut in the database, so a long value never reaches the
 * runner whole. A text keeps its first characters. A list or an object over the cap (as JSON)
 * becomes the first characters of its JSON, a text; under the cap it stays as it is, as JSON.
 * The columns are named by position, so the SQL inside needs no names of its own.
 */
export function cutCellsSql(sql: string, columns: readonly { type: RqlType }[]): string {
  const names = columns.map((_, i) => `c${i + 1}`);
  const cells = columns.map(({ type }, i) => {
    const name = names[i];
    if (type === "text") return `left(${name}::text, ${SQL_CELL_CHARS}) as ${name}`;
    if (!LONG_TYPES.has(type)) return name;
    const json = `to_jsonb(${name})`;
    return `case when length(${json}::text) > ${RQL_LIMITS.maxCellChars} then to_jsonb(left(${json}::text, ${SQL_CELL_CHARS})) else ${json} end as ${name}`;
  });
  return `select ${cells.join(", ")} from (${sql}) as rql_rows(${names.join(", ")})`;
}

/** A character of a cut cell is 6 bytes of JSON at most (an escaped control character). */
const LONG_CELL_BYTES = SQL_CELL_CHARS * 6 + 2;
/** A number, a boolean or a timestamp, as the driver gives it. */
const SHORT_CELL_BYTES = 128;

/** The most bytes of JSON one row of these columns takes once `cutCellsSql` cut its cells. */
export function maxRowBytes(columns: readonly { type: RqlType }[]): number {
  return columns.reduce(
    (sum, { type }) => sum + (LONG_TYPES.has(type) ? LONG_CELL_BYTES : SHORT_CELL_BYTES) + 1,
    2,
  );
}

/** The pg driver gives numeric and bigint values as strings, and timestamps as Dates. */
function normalizeValue(value: unknown, type: RqlType | undefined): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (type === "integer" || type === "number") {
    if (typeof value === "string" || typeof value === "bigint") return Number(value);
  }
  return value;
}

/**
 * A text over the cap keeps its first `maxCellChars` characters. A list or an object over the cap
 * (as JSON) becomes the first `maxCellChars` characters of its JSON, a text.
 */
function cutRow(row: readonly unknown[]): { row: unknown[]; cut: boolean } {
  let cut = false;
  const cells = row.map((value) => {
    const max = RQL_LIMITS.maxCellChars;
    if (typeof value === "string") {
      if (value.length <= max) return value;
      cut = true;
      return value.slice(0, max);
    }
    if (value !== null && typeof value === "object" && !(value instanceof Date)) {
      const json = JSON.stringify(value);
      if (json.length <= max) return value;
      cut = true;
      return json.slice(0, max);
    }
    return value;
  });
  return { row: cells, cut };
}

/** The UTF-8 bytes of the row as JSON, and the comma after it. */
function rowBytes(row: readonly unknown[]): number {
  return Buffer.byteLength(JSON.stringify(row), "utf8") + 1;
}
