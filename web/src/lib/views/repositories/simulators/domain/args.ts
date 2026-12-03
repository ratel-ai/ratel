import { createHash } from "node:crypto";

/** A recorded call as the answer reads it. */
export type Recording = { args: unknown; result: unknown };

/**
 * The JSON text of a value with object keys sorted at each depth, so two args that differ only in
 * key order are the same call.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sorted(value)) ?? "null";
}

/** The SHA-256 (hex) of the canonical JSON of the args. */
export function argsHash(args: unknown): string {
  return createHash("sha256").update(canonicalJson(args)).digest("hex");
}

/**
 * The recordings nearest to the args, at most `limit`: the share of `path=value` leaves the two
 * args have in common (Jaccard), then the share of paths. On a tie the earlier recording (the
 * newer, as the store gives them) goes first.
 */
export function nearestRecordings<T extends Recording>(
  args: unknown,
  recordings: readonly T[],
  limit: number,
): T[] {
  const target = leaves(args);
  return recordings
    .map((recording, order) => {
      const other = leaves(recording.args);
      return {
        recording,
        order,
        values: jaccard(target.values, other.values),
        paths: jaccard(target.paths, other.paths),
      };
    })
    .sort((a, b) => b.values - a.values || b.paths - a.paths || a.order - b.order)
    .slice(0, limit)
    .map((scored) => scored.recording);
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
  );
}

function leaves(value: unknown): { values: Set<string>; paths: Set<string> } {
  const values = new Set<string>();
  const paths = new Set<string>();
  const walk = (item: unknown, path: string) => {
    if (Array.isArray(item)) {
      for (const child of item) walk(child, `${path}[]`);
      return;
    }
    if (item !== null && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) walk(child, `${path}.${key}`);
      return;
    }
    paths.add(path);
    values.add(`${path}=${typeof item === "string" ? item.toLowerCase() : String(item)}`);
  };
  walk(value, "");
  return { values, paths };
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared += 1;
  return shared / (a.size + b.size - shared);
}
