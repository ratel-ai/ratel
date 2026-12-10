import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

/**
 * RTL-2165: Postgres is the record of telemetry and ClickHouse holds a copy (ADR-0024). Every
 * write of a copied table therefore tells the copy: it calls `markChanged` (or
 * `markChangedWhere`) on its own transaction, or says why it needs not with a
 * `// clickhouse-copy: <why>` comment right above it (new rows the cursor copy reads; a retention
 * prune, which the ClickHouse retention job repeats).
 *
 * A source check, so it is a net, not a proof: it looks for the mark in the statement around each
 * insert, update or delete of a copied table.
 */

const ROOTS = ["src/lib", "src/app", "src/ingest-replay.ts", "scripts"];

/** The Postgres sources of the ClickHouse tables, as drizzle names and as SQL names. */
const DRIZZLE = [
  "otelSpans",
  "otelLogs",
  "otelTraceSummaries",
  "traceScores",
  "traceScorers",
  "events",
  "eventMetrics",
  "traceEvents",
  "traceTurns",
  "traceTurnSteps",
];
const SQL = [
  "otel_spans",
  "otel_logs",
  "otel_trace_summaries",
  "trace_scores",
  "trace_scorers",
  "events",
  "event_metrics",
  "trace_events",
  "trace_turns",
  "trace_turn_steps",
];

const TABLE_WRITE = new RegExp(
  `\\.(?:insert|update|delete)\\((?:${DRIZZLE.join("|")})\\)|\\b(?:insert\\s+into|update|delete\\s+from)\\s+(?:(?:public\\.)?(?:${SQL.join("|")})\\b|\\$\\{(?:${DRIZZLE.join("|")}|sql\\.identifier\\())`,
  "gi",
);
const MARK = /mark\w*Changed|clickhouse-copy:/;
/** How far around a match the statement and its mark are looked for. */
const BEFORE = 1200;
const AFTER = 2500;

function sourceFiles(entry: string): string[] {
  if (!statSync(entry).isDirectory()) return [entry];
  return readdirSync(entry).flatMap((name) => {
    const full = path.join(entry, name);
    if (statSync(full).isDirectory()) return name === "node_modules" ? [] : sourceFiles(full);
    return /\.(tsx?|mts)$/.test(name) &&
      !/\.test\.tsx?$/.test(name) &&
      !/(test|integration)-support\.tsx?$/.test(name) &&
      !/fixtures?\.tsx?$/.test(name)
      ? [full]
      : [];
  });
}

/** The writes of copied tables with no mark near them, as `file:line statement`. */
function unmarkedWrites(files: readonly string[]): { writes: number; unmarked: string[] } {
  const unmarked: string[] = [];
  let writes = 0;
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(TABLE_WRITE)) {
      writes += 1;
      const around = source.slice(Math.max(0, match.index - BEFORE), match.index + AFTER);
      if (MARK.test(around)) continue;
      unmarked.push(`${file}:${source.slice(0, match.index).split("\n").length} ${match[0]}`);
    }
  }
  return { writes, unmarked };
}

test("every write of a copied telemetry table marks it for ClickHouse, or says why not", () => {
  const { writes, unmarked } = unmarkedWrites(ROOTS.flatMap((root) => sourceFiles(root)));
  assert.ok(writes > 20, "the check still finds the telemetry writes");
  assert.deepEqual(
    unmarked,
    [],
    "call markChanged on the write's transaction, or add a `// clickhouse-copy: <why>` comment",
  );
});

test("the guard finds a write without a mark", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "copy-guard-"));
  const file = path.join(dir, "write.ts");
  try {
    writeFileSync(
      file,
      "await db.update(otelTraceSummaries).set({ properties: {} });\n" +
        "await tx.execute(sql`delete from trace_events where id = ${id}`);\n",
    );
    assert.equal(unmarkedWrites([file]).unmarked.length, 2);
    writeFileSync(
      file,
      "await db.update(otelTraceSummaries).set({ properties: {} });\nawait markChanged(tx, 'traces', rows);\n",
    );
    assert.equal(unmarkedWrites([file]).unmarked.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
