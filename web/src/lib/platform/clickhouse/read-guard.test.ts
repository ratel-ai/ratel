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
 * RTL-2280: ClickHouse is the only store the app reads trace data from. No reader of the six tables
 * of decision events-move (`otel_spans`, `otel_logs`, `otel_trace_summaries`, `trace_scores`,
 * `trace_events`, `trace_event_hits`) keeps a Postgres branch, so every source file that still reads
 * one of them in Postgres is in `ALLOWED`, with the reason: the writer side (the dual write, the
 * backfills, the copy back and the prunes), which RTL-2281 removes, and the agent run rollup. A
 * ClickHouse path in the same file does not excuse a read: that is the fall back this check refuses.
 *
 * A source check, so it is a net, not a proof (as `write-guard.test.ts`). It covers `web/src`,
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

/**
 * The files that read the six tables in Postgres with no ClickHouse path of their own, and why.
 * Paths from `web/`; an edition file is `ee:` and its path in the edition.
 */
const ALLOWED: Record<string, string> = {
  // The dual write: it reads back the Postgres rows it has just written, to copy them. With
  // `telemetry.clickhouse.only` those rows go to ClickHouse alone and this code does not run.
  "src/lib/ingest/otlp/clickhouse-write.ts": "the dual write reads the rows it just wrote",
  "src/lib/ingest/trace-events/clickhouse-write.ts": "the dual write reads the rows it just wrote",
  "src/lib/synthesis/traces/clickhouse-write.ts": "the dual write reads the rows it just wrote",
  "src/lib/synthesis/traces/clickhouse-stage.ts": "the dual write reads the rows it just staged",
  "src/lib/views/scorers/clickhouse-write.ts": "the dual write reads the rows it just wrote",
  "src/lib/ledger/turns/clickhouse-write.ts":
    "the dual write of the rollup reads its Postgres rows",
  // The Postgres writers: the write of a span or an event checks what Postgres holds, and the
  // updates of the stored rows (settle, reprice, property erase) find their rows there.
  "src/lib/ingest/otlp/queries.ts": "the span write skips the spans Postgres holds",
  "src/lib/ingest/otlp/run-sessions.ts": "the settle of run sessions updates the Postgres rows",
  "src/lib/ingest/trace-events/consolidate.ts": "the event write skips the events Postgres holds",
  "src/lib/synthesis/model-pricing/reprice.ts": "the reprice updates the Postgres spans",
  "src/lib/synthesis/traces/property-values.ts": "the property erase updates the Postgres rows",
  "src/lib/synthesis/traces/summary-refresh.ts": "the Postgres summary sweep builds from the spans",
  "src/ingest-replay.ts": "the replay rebuilds the Postgres rows",
  // The backfills of Postgres columns, the copy back and the prunes by age.
  "src/lib/ingest/otlp/dimensions/backfill.ts": "a backfill of Postgres span columns",
  "src/lib/synthesis/traces/property-backfill.ts": "a backfill of Postgres properties",
  "src/lib/synthesis/traces/session-user-backfill.ts": "a backfill of Postgres session users",
  "src/lib/synthesis/traces/span-attribute-backfill.ts": "a backfill of Postgres span attributes",
  "src/lib/platform/clickhouse/copy-back.ts": "the copy to Postgres checks what Postgres holds",
  "src/lib/synthesis/traces/queries.ts": "the Postgres retention prunes",
  "src/lib/ingest/trace-events/maintenance.ts": "the Postgres retention prune of trace_events",
  // The agent run rollup (decision fits-agent-rollup): its files are not changed here.
  "src/lib/ledger/turns/agent-run-backfill.ts": "the agent run rollup, owned elsewhere",
  // Scripts for a local Postgres.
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

/** The files that read the six tables in Postgres and are not allowed, as `key:line read`. */
function postgresReads(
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
    if (matches.length === 0) continue;
    if (key in allowed) {
      used.add(key);
      continue;
    }
    for (const match of matches)
      missing.push(`${key}:${source.slice(0, match.index).split("\n").length} ${match[0]}`);
  }
  return { reads, missing, used };
}

test("no reader of the six trace tables reads Postgres, unless allowed with a reason", () => {
  const files = sources();
  const { reads, missing, used } = postgresReads(files, ALLOWED);
  assert.ok(reads > 30, "the check still finds the reads");
  assert.deepEqual(
    missing,
    [],
    "read ClickHouse (telemetryReadClient()), the only store of trace data, or add a writer to ALLOWED with the reason",
  );
  // An entry whose file reads no table now goes. Edition entries only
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

test("the guard finds a Postgres read of a span table and of trace_events", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "read-guard-"));
  const file = path.join(dir, "read.ts");
  const at = [{ key: "src/lib/planted.ts", file }];
  try {
    writeFileSync(file, "const rows = await db.select().from(otelSpans).where(cond);\n");
    assert.equal(postgresReads(at).missing.length, 1);
    writeFileSync(file, "await db.execute(sql`select count(*) from otel_trace_summaries`);\n");
    assert.equal(postgresReads(at).missing.length, 1);
    writeFileSync(file, "await db.select().from(runs).innerJoin(otelLogs, on);\n");
    assert.equal(postgresReads(at).missing.length, 1);
    writeFileSync(file, "const rows = await db.select().from(traceEvents);\n");
    assert.equal(postgresReads(at).missing.length, 1);
    writeFileSync(
      file,
      "await db.execute(sql`select * from public.trace_events e join trace_event_hits h on true`);\n",
    );
    assert.equal(postgresReads(at).missing.length, 2);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the guard reads
    writeFileSync(file, "await db.execute(sql`select 1 from ${traceScores} r`);\n");
    assert.equal(postgresReads(at).missing.length, 1);
    // A ClickHouse path does not excuse a Postgres branch beside it; an allowed file passes.
    writeFileSync(
      file,
      "const client = await telemetryReadClient();\n" +
        "if (client) return readCh(client);\n" +
        "return db.select().from(traceEvents);\n",
    );
    assert.equal(postgresReads(at).missing.length, 1);
    writeFileSync(file, "const rows = await db.select().from(otelSpans);\n");
    assert.equal(postgresReads(at, { "src/lib/planted.ts": "a test" }).missing.length, 0);
    // A table of another name is no read of the six.
    writeFileSync(file, "await db.select().from(traceScorers);\nselect * from trace_turns;\n");
    assert.equal(postgresReads(at).reads, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
