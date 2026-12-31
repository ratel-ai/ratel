import type { RqlType } from "./catalog";
import { RQL_LIMITS } from "./limits";

/**
 * The bounds of a result: a cell longer than `maxCellChars` is cut, and the rows stop before
 * their JSON passes `maxResultBytes`. Each cut marks the result truncated. The cut is made twice:
 * in the database, before a cell is sent (`cutCellsClickHouseSql`), and here.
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

/**
 * The driver gives a 64-bit integer as a string, and ClickHouse gives a computed boolean (a
 * comparison is a `UInt8`) as 0 or 1; a Date becomes ISO 8601 text.
 */
function normalizeValue(value: unknown, type: RqlType | undefined): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (type === "integer" || type === "number") {
    if (typeof value === "string" || typeof value === "bigint") return Number(value);
  }
  if (type === "boolean" && typeof value === "number") return value !== 0;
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
