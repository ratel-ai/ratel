import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

/**
 * RTL-2252: with `telemetry.clickhouse.only` the six tables of decision events-move hold no
 * Postgres row, so a read of one of them that has no ClickHouse path reads nothing, in silence.
 * Every source file that reads one of them therefore also picks the store: it calls one of the
 * functions of `CLICKHOUSE_PATH`, which give the ClickHouse client when the reads (or the setting)
 * use ClickHouse. A file that must read Postgres is in `ALLOWED`, with the reason.
 *
 * A source check, so it is a net, not a proof (as `write-guard.test.ts`): it works per file, so a
 * new Postgres read in a file that has a ClickHouse path already is not seen. It covers `web/src`,
 * `web/scripts` and the edition (`RATEL_EDITION_DIR`, else `ee/src`) when one is checked out.
 */

const WEB = process.cwd();
const ROOTS = ["src/lib", "src/app", "src/ingest-replay.ts", "scripts"];

/** The edition folder, as `scripts/link-ee.mjs` finds it, or null for the open-source tree. */
function editionDir(): string | null {
  const named = process.env.RATEL_EDITION_DIR;
  const dir = named ? path.resolve(WEB, named) : path.resolve(WEB, "../ee/src");
  return existsSync(dir) && statSync(dir).isDirectory() ? dir : null;
}

const DRIZZLE = [
  "otelSpans",
  "otelLogs",
  "otelTraceSummaries",
  "traceScores",
  "traceEvents",
  "traceEventHits",
];
const SQL = [
  "otel_spans",
  "otel_logs",
  "otel_trace_summaries",
  "trace_scores",
  "trace_events",
  "trace_event_hits",
];

/**
 * A read: drizzle's `.from(t)`, `.innerJoin(t, …)` and the like, `db.query.t`, and in SQL text
 * `from t` or `join t` (with `public.` or as `${t}`).
 */
const TABLE_READ = new RegExp(
  `\\.(?:from|(?:inner|left|right|full|cross)?[jJ]oin)\\((?:${DRIZZLE.join("|")})\\b` +
    `|\\bquery\\.(?:${DRIZZLE.join("|")})\\.` +
    `|\\b(?:from|join)\\s+(?:(?:public\\.)?(?:${SQL.join("|")})\\b|\\$\\{(?:${DRIZZLE.join("|")})\\})`,
  "g",
);

/** The calls that pick ClickHouse for a read: the core's, then the edition's. */
const CLICKHOUSE_PATH = new RegExp(
  `\\b(?:${[
    "telemetryReadStore",
    "telemetryReadClient",
    "withTelemetryReads",
    "analysisReadClient",
    "clickHouseOnly",
    "onlyReadClient",
    "onTraceStore",
    "withClickHouseStage",
    "onClickHouseStage",
    "stageTraces",
    "telemetryClickHouse",
    "openAppClickHouse",
  ].join("|")})\\(`,
);

/**
 * The files that read the six tables in Postgres with no ClickHouse path of their own, and why.
 * Paths from `web/`; an edition file is `ee:` and its path in the edition.
 */
const ALLOWED: Record<string, string> = {
  // The dual write (part 1): it reads back the Postgres rows it has just written, to copy them.
  // With the setting on those rows are written to ClickHouse alone and this code does not run.
  "src/lib/ingest/otlp/clickhouse-write.ts": "the dual write reads the rows it just wrote",
  "src/lib/ingest/trace-events/clickhouse-write.ts": "the dual write reads the rows it just wrote",
  "src/lib/synthesis/traces/clickhouse-write.ts": "the dual write reads the rows it just wrote",
  "src/lib/views/scorers/clickhouse-write.ts": "the dual write reads the rows it just wrote",
  // The way back (RTL-2254): it fills Postgres from ClickHouse, and reads Postgres to skip rows
  // that are there.
  "src/lib/platform/clickhouse/copy-back.ts": "the copy to Postgres checks what Postgres holds",
  // The Postgres branch of a reader whose caller picks the store.
  "src/lib/ingest/trace-events/queries.ts":
    "the Postgres branch: mcp/operations/joins.ts and playground/prompts.ts pick the store",
  "src/lib/synthesis/traces/summary-gaps.ts":
    "the Postgres branch of synthesis/traces/queries.ts, which picks the store",
  "src/lib/synthesis/traces/span-dimensions.ts":
    "Postgres SQL fragments of the trace readers, which pick the store",
  "src/lib/views/scorers/metrics.ts":
    "the Postgres source of RQL's scores; synthesis/metrics/query.ts reads ClickHouse when it can",
  // A prune of Postgres rows by age: ClickHouse's own retention prunes its copy.
  "src/lib/ingest/trace-events/maintenance.ts": "the Postgres retention prune of trace_events",
  // Scripts for a local Postgres, never run with the setting on.
  "scripts/seed.mts": "the seed of a local Postgres",
  "scripts/demo-github-flow.mts": "a demo on a local Postgres",
  "scripts/load-test-turn-build.mts": "a load test of the Postgres turn build",
};

function sourceFiles(entry: string): string[] {
  if (!existsSync(entry)) return [];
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

type Source = { key: string; file: string };

/** The files to check, keyed as `ALLOWED` keys them. */
function sources(): Source[] {
  const web = ROOTS.flatMap((root) => sourceFiles(root)).map((file) => ({
    key: path.relative(WEB, path.resolve(WEB, file)).split(path.sep).join("/"),
    file,
  }));
  const edition = editionDir();
  if (!edition) return web;
  return [
    // The edition's route stubs, copied into the app, are read in the edition itself.
    ...web.filter(({ key }) => !key.startsWith("src/app/(ee)/")),
    ...sourceFiles(edition).map((file) => ({
      key: `ee:${path.relative(edition, file).split(path.sep).join("/")}`,
      file,
    })),
  ];
}

/** The files that read the six tables with no ClickHouse path, as `key:line read`. */
function unpathedReads(
  files: readonly Source[],
  allowed: Readonly<Record<string, string>> = {},
): { reads: number; missing: string[]; used: Set<string> } {
  const missing: string[] = [];
  const used = new Set<string>();
  let reads = 0;
  for (const { key, file } of files) {
    const source = readFileSync(file, "utf8");
    const matches = [...source.matchAll(TABLE_READ)];
    reads += matches.length;
    if (matches.length === 0 || CLICKHOUSE_PATH.test(source)) continue;
    if (key in allowed) {
      used.add(key);
      continue;
    }
    for (const match of matches)
      missing.push(`${key}:${source.slice(0, match.index).split("\n").length} ${match[0]}`);
  }
  return { reads, missing, used };
}

test("every read of the six trace tables has a ClickHouse path, or is allowed with a reason", () => {
  const files = sources();
  const { reads, missing, used } = unpathedReads(files, ALLOWED);
  assert.ok(reads > 100, "the check still finds the reads");
  assert.deepEqual(
    missing,
    [],
    "read ClickHouse when it holds the rows (telemetryReadClient(), onlyReadClient(), a stage), or add the file to ALLOWED with the reason",
  );
  // An entry whose file reads no table, or has a ClickHouse path now, goes. Edition entries only
  // when the edition is there.
  const edition = editionDir() !== null;
  const stale = Object.keys(ALLOWED).filter(
    (key) => !used.has(key) && (edition || !key.startsWith("ee:")),
  );
  assert.deepEqual(stale, [], "remove the ALLOWED entries that no longer need it");
});

test("each allowed file has a reason", () => {
  for (const [key, reason] of Object.entries(ALLOWED))
    assert.ok(reason.trim().length >= 10, `${key} needs a reason`);
});

test("the guard finds a read with no ClickHouse path, of a span table and of trace_events", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "read-guard-"));
  const file = path.join(dir, "read.ts");
  const at = [{ key: "src/lib/planted.ts", file }];
  try {
    writeFileSync(file, "const rows = await db.select().from(otelSpans).where(cond);\n");
    assert.equal(unpathedReads(at).missing.length, 1);
    writeFileSync(file, "await db.execute(sql`select count(*) from otel_trace_summaries`);\n");
    assert.equal(unpathedReads(at).missing.length, 1);
    writeFileSync(file, "await db.select().from(runs).innerJoin(otelLogs, on);\n");
    assert.equal(unpathedReads(at).missing.length, 1);
    writeFileSync(file, "const rows = await db.select().from(traceEvents);\n");
    assert.equal(unpathedReads(at).missing.length, 1);
    writeFileSync(
      file,
      "await db.execute(sql`select * from public.trace_events e join trace_event_hits h on true`);\n",
    );
    assert.equal(unpathedReads(at).missing.length, 2);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the guard reads
    writeFileSync(file, "await db.execute(sql`select 1 from ${traceScores} r`);\n");
    assert.equal(unpathedReads(at).missing.length, 1);
    // With a ClickHouse path, or allowed, it passes.
    writeFileSync(
      file,
      "const client = await telemetryReadClient();\n" +
        "if (client) return readCh(client);\n" +
        "return db.select().from(traceEvents);\n",
    );
    assert.equal(unpathedReads(at).missing.length, 0);
    writeFileSync(file, "const rows = await db.select().from(otelSpans);\n");
    assert.equal(unpathedReads(at, { "src/lib/planted.ts": "a test" }).missing.length, 0);
    // A table of another name is no read of the six.
    writeFileSync(file, "await db.select().from(traceScorers);\nselect * from trace_turns;\n");
    assert.equal(unpathedReads(at).reads, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
