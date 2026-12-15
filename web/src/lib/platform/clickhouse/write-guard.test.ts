import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

/**
 * RTL-2192: a write of a Postgres table that ClickHouse holds a copy of (the scorers, the model
 * calls, the turns that make the task lists; ADR-0025) goes to Postgres and then at once to
 * ClickHouse. Every write of such a source therefore calls the direct write
 * (`writeClickHouse`, `writeClickHouseWhere`, `executeAndWrite` or a module's
 * `write...ToClickHouse`), or says why it needs not with a `// clickhouse-write: <why>` comment
 * right above it (a retention prune, which the ClickHouse retention job repeats; columns
 * ClickHouse does not hold).
 *
 * A source check, so it is a net, not a proof: it looks for the call in the statement around each
 * insert, update or delete of such a table.
 */

const ROOTS = ["src/lib", "src/app", "src/ingest-replay.ts", "scripts"];

/** The Postgres sources of the ClickHouse tables, as drizzle names and as SQL names. */
const DRIZZLE = ["traceScorers", "events", "eventMetrics", "traceTurns", "traceTurnSteps"];
const SQL = ["trace_scorers", "events", "event_metrics", "trace_turns", "trace_turn_steps"];

const TABLE_WRITE = new RegExp(
  `\\.(?:insert|update|delete)\\((?:${DRIZZLE.join("|")})\\)|\\b(?:insert\\s+into|update|delete\\s+from)\\s+(?:(?:public\\.)?(?:${SQL.join("|")})\\b|\\$\\{(?:${DRIZZLE.join("|")}|sql\\.identifier\\())`,
  "gi",
);
const DIRECT_WRITE = /\b(?:write\w*ClickHouse\w*|executeAndWrite)\(|clickhouse-write:/;
/** How far around a match the statement and its direct write are looked for. */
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

/** The writes of the source tables with no direct write near them, as `file:line statement`. */
function unwrittenWrites(files: readonly string[]): { writes: number; missing: string[] } {
  const missing: string[] = [];
  let writes = 0;
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(TABLE_WRITE)) {
      writes += 1;
      const around = source.slice(Math.max(0, match.index - BEFORE), match.index + AFTER);
      if (DIRECT_WRITE.test(around)) continue;
      missing.push(`${file}:${source.slice(0, match.index).split("\n").length} ${match[0]}`);
    }
  }
  return { writes, missing };
}

test("every write of a telemetry table writes ClickHouse too, or says why not", () => {
  const { writes, missing } = unwrittenWrites(ROOTS.flatMap((root) => sourceFiles(root)));
  assert.ok(writes > 20, "the check still finds the telemetry writes");
  assert.deepEqual(
    missing,
    [],
    "call writeClickHouse after the write, or add a `// clickhouse-write: <why>` comment",
  );
});

/**
 * RTL-2281: ClickHouse alone stores the trace data, so no code writes the six Postgres tables
 * (`otel_spans`, `otel_logs`, `otel_trace_summaries`, `trace_scores`, `trace_events`,
 * `trace_event_hits`). The one exception is a stage of ClickHouse rows (`withClickHouseStage`,
 * `onClickHouseStage`, `stageTraces`): temporary tables of those names, which a job changes with
 * its own SQL and which are dropped at the commit. An update or a delete of a missing table fails
 * only when it runs, so this is the one place it shows before then.
 */
const ONLY_DRIZZLE = [
  "otelSpans",
  "otelLogs",
  "otelTraceSummaries",
  "traceScores",
  "traceEvents",
  "traceEventHits",
];
const ONLY_SQL = [
  "otel_spans",
  "otel_logs",
  "otel_trace_summaries",
  "trace_scores",
  "trace_events",
  "trace_event_hits",
];
const ONLY_INSERT = new RegExp(
  `\\.(?:insert|update|delete)\\((?:${ONLY_DRIZZLE.join("|")})\\)|\\b(?:insert\\s+into|update|delete\\s+from)\\s+(?:(?:public\\.)?(?:${ONLY_SQL.join("|")})\\b|\\$\\{(?:${ONLY_DRIZZLE.join("|")})\\})`,
  "gi",
);
const ON_STAGE = /\b(?:withClickHouseStage|onClickHouseStage|stageTraces)\(|clickhouse-stage:/;

/** The writes of the six tables that do not run on a stage. */
function uncheckedInserts(files: readonly string[]): { inserts: number; missing: string[] } {
  const missing: string[] = [];
  let inserts = 0;
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(ONLY_INSERT)) {
      inserts += 1;
      const before = source.slice(Math.max(0, match.index - BEFORE), match.index);
      if (ON_STAGE.test(before)) continue;
      missing.push(`${file}:${source.slice(0, match.index).split("\n").length} ${match[0]}`);
    }
  }
  return { inserts, missing };
}

test("no code writes the six trace tables in Postgres, except on a stage", () => {
  const { missing } = uncheckedInserts(ROOTS.flatMap((root) => sourceFiles(root)));
  assert.deepEqual(
    missing,
    [],
    "write the trace data to ClickHouse (build the rows, writeClickHouseRows), or run the statement on a stage; a statement its caller runs on a stage says so with `// clickhouse-stage: <caller>`",
  );
});

test("the guard finds a Postgres write of the trace data", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "only-guard-"));
  const file = path.join(dir, "write.ts");
  try {
    writeFileSync(file, "await tx.insert(otelSpans).values(rows);\n");
    assert.equal(uncheckedInserts([file]).missing.length, 1);
    // A check of the old setting excuses nothing now.
    writeFileSync(
      file,
      "if (clickHouseOnly()) return writeOnly(rows);\nawait tx.insert(otelSpans).values(rows);\n",
    );
    assert.equal(uncheckedInserts([file]).missing.length, 1);
    // RTL-2288: an update or a delete is a write too.
    writeFileSync(file, "await db.execute(sql`update otel_spans set properties = null`);\n");
    assert.equal(uncheckedInserts([file]).missing.length, 1);
    writeFileSync(file, "await db.delete(otelLogs).where(cond);\n");
    assert.equal(uncheckedInserts([file]).missing.length, 1);
    writeFileSync(
      file,
      "await onClickHouseStage(db, traces, (on) =>\n  on.execute(sql`update ${otelSpans} set cost_usd = 1`),\n);\n",
    );
    assert.equal(uncheckedInserts([file]).missing.length, 0);
    // RTL-2269: the trace events and their hits follow the setting too.
    writeFileSync(file, "await tx.insert(traceEvents).values(rows);\n");
    assert.equal(uncheckedInserts([file]).missing.length, 1);
    writeFileSync(file, "await tx.insert(traceEventHits).values(hits).onConflictDoNothing();\n");
    assert.equal(uncheckedInserts([file]).missing.length, 1);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the guard reads
    writeFileSync(file, "await db.execute(sql`delete from trace_event_hits where id = ${id}`);\n");
    assert.equal(uncheckedInserts([file]).missing.length, 1);
    writeFileSync(
      file,
      "// clickhouse-only: a demo script\nawait tx.insert(traceEvents).values(rows);\n",
    );
    assert.equal(uncheckedInserts([file]).missing.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the guard finds a write without the ClickHouse write", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "write-guard-"));
  const file = path.join(dir, "write.ts");
  try {
    writeFileSync(
      file,
      "await db.update(traceScorers).set({ name: 'x' });\n" +
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the guard reads
        "await tx.execute(sql`delete from events where id = ${id}`);\n" +
        "await tx.insert(eventMetrics).values(metrics);\n",
    );
    assert.equal(unwrittenWrites([file]).missing.length, 3);
    writeFileSync(
      file,
      "await db.update(traceScorers).set({ name: 'x' });\n" +
        "await writeClickHouse(db, scorersReader, rows);\n",
    );
    assert.equal(unwrittenWrites([file]).missing.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
