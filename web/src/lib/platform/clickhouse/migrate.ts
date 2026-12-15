import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ClickHouseClient } from "@clickhouse/client";
import { type ClickHouseSettings, openClickHouse } from "@/lib/platform/clickhouse/client";
import { getLogger } from "@/lib/platform/logger";

/** The numbered SQL files of the telemetry tables (ADR-0025). */
export const CLICKHOUSE_MIGRATIONS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "migrations",
);

/** The runner's own journal, in the telemetry database: one row per applied file. */
export const JOURNAL_TABLE = "ratel_migrations";

/** A migration file: `0001_spans.sql` has the name `0001_spans`. */
export type ClickHouseMigration = { name: string; sql: string; checksum: string };

/** One row of the journal. */
export type AppliedClickHouseMigration = { name: string; checksum: string };

const FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

/** The migration files of `folder`, by number. A `.sql` file that is not `NNNN_name.sql` throws. */
export function readClickHouseMigrations(
  folder: string = CLICKHOUSE_MIGRATIONS_DIR,
): ClickHouseMigration[] {
  const files = readdirSync(folder)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  const seen = new Set<string>();
  return files.map((file) => {
    const match = FILE.exec(file);
    if (!match) throw new Error(`ClickHouse migration ${file}: name it NNNN_name.sql`);
    const number = match[1] as string;
    if (seen.has(number)) throw new Error(`ClickHouse migration ${file}: number ${number} twice`);
    seen.add(number);
    const sql = readFileSync(join(folder, file), "utf8");
    return {
      name: file.slice(0, -".sql".length),
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
    };
  });
}

/**
 * The SQL of a migration for this deployment. A file writes `{on_cluster}` after the name in each
 * DDL statement and a plain engine (`ReplacingMergeTree(version, is_deleted)`). Without a cluster,
 * `{on_cluster}` goes away and the engine stays. With one, `{on_cluster}` becomes
 * `ON CLUSTER <cluster>` and each `*MergeTree` engine becomes its `Replicated*` twin, kept in
 * Keeper under the server's `{shard}` and `{replica}` macros.
 */
export function renderClickHouseSql(sql: string, cluster?: string): string {
  if (!cluster) return sql.replaceAll(" {on_cluster}", "").replaceAll("{on_cluster}", "");
  const onCluster = `ON CLUSTER ${quoteIdentifier(cluster)}`;
  return sql
    .replaceAll("{on_cluster}", onCluster)
    .replace(/ENGINE\s*=\s*(\w*)MergeTree\s*\(([^)]*)\)/g, (_all, family: string, args: string) => {
      const keeper = "'/clickhouse/tables/{shard}/{database}/{table}', '{replica}'";
      const rest = args.trim();
      return `ENGINE = Replicated${family}MergeTree(${keeper}${rest ? `, ${rest}` : ""})`;
    });
}

/** The statements of a file: ClickHouse takes one per request. `--` comment lines are dropped. */
export function splitStatements(sql: string): string[] {
  const text = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  return text
    .split(/;\s*(?:\n|$)/)
    .map((statement) => statement.trim())
    .filter(Boolean);
}

/**
 * The files still to apply, in order. Throws when the journal does not match the files: an
 * applied file that changed or is gone means the database is not what the files describe.
 */
export function pendingClickHouseMigrations(
  files: ClickHouseMigration[],
  applied: AppliedClickHouseMigration[],
): ClickHouseMigration[] {
  const byName = new Map(files.map((file) => [file.name, file]));
  const problems: string[] = [];
  for (const row of applied) {
    const file = byName.get(row.name);
    if (!file) problems.push(`${row.name} is applied but has no file`);
    else if (file.checksum !== row.checksum)
      problems.push(`${row.name} changed after it was applied`);
  }
  if (problems.length > 0) {
    throw new Error(
      `ClickHouse migration drift; no migration was applied:\n  ${problems.join("\n  ")}\nAdd a new numbered file instead of editing an applied one.`,
    );
  }
  const done = new Set(applied.map((row) => row.name));
  return files.filter((file) => !done.has(file.name));
}

export type ClickHouseMigrateOptions = {
  settings: ClickHouseSettings;
  migrationsFolder?: string;
  /**
   * The journal of the folder, in the telemetry database: each folder of migrations has its own
   * (`ratel_migrations` for the telemetry tables), so the numbers of two folders never meet.
   */
  journalTable?: string;
  /**
   * Names a file writes as `{name}`, filled in before it runs: for example the database of the
   * telemetry tables. The checksum is of the file as written.
   */
  replacements?: Readonly<Record<string, string>>;
  log?: (line: string) => void;
};

/** A file with each `{name}` of `replacements` filled in. */
export function fillClickHouseSql(
  sql: string,
  replacements: Readonly<Record<string, string>> = {},
): string {
  return Object.entries(replacements).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, value),
    sql,
  );
}

/**
 * Create the database, then apply each pending file once and record it in the journal. Every
 * statement must be safe to run twice (`IF NOT EXISTS`): two processes that migrate at the same
 * time may both apply a file, and the journal (a ReplacingMergeTree) keeps one row of it.
 * Returns the names applied. Throws on drift or a failed statement.
 */
export async function runClickHouseMigrations({
  settings,
  migrationsFolder = CLICKHOUSE_MIGRATIONS_DIR,
  journalTable = JOURNAL_TABLE,
  replacements,
  log = (line) => getLogger("clickhouse").info(line),
}: ClickHouseMigrateOptions): Promise<string[]> {
  const journal = quoteIdentifier(journalTable);
  const files = readClickHouseMigrations(migrationsFolder);
  const cluster = settings.cluster;
  const server = await openClickHouse(settings, { database: null });
  try {
    await server.command({
      query: renderClickHouseSql(
        `CREATE DATABASE IF NOT EXISTS ${quoteIdentifier(settings.database)} {on_cluster}`,
        cluster,
      ),
    });
  } finally {
    await server.close();
  }
  const client = await openClickHouse(settings);
  try {
    await client.command({
      query: renderClickHouseSql(
        `CREATE TABLE IF NOT EXISTS ${journal} {on_cluster} (
          name String,
          checksum String,
          applied_at DateTime64(3, 'UTC') DEFAULT now64(3)
        ) ENGINE = ReplacingMergeTree(applied_at) ORDER BY name`,
        cluster,
      ),
    });
    const applied = await readJournal(client, journal);
    const pending = pendingClickHouseMigrations(files, applied);
    for (const migration of pending) {
      const sql = renderClickHouseSql(fillClickHouseSql(migration.sql, replacements), cluster);
      for (const statement of splitStatements(sql)) {
        try {
          await client.command({ query: statement });
        } catch (error) {
          throw new ClickHouseMigrationError(migration.name, journalTable, error);
        }
      }
      await client.insert({
        table: journalTable,
        values: [{ name: migration.name, checksum: migration.checksum }],
        format: "JSONEachRow",
      });
      log(`[clickhouse] applied ${migration.name}`);
    }
    return pending.map((migration) => migration.name);
  } finally {
    await client.close();
  }
}

/** A statement of a migration file that ClickHouse refused: the file and the journal it is for. */
export class ClickHouseMigrationError extends Error {
  constructor(
    readonly file: string,
    readonly journal: string,
    cause: unknown,
  ) {
    super(
      `ClickHouse migration ${file}: ${cause instanceof Error ? cause.message : String(cause)}`,
      {
        cause,
      },
    );
    this.name = "ClickHouseMigrationError";
  }
}

/** What `runMigrationStep` logs when a ClickHouse migration fails. */
export type ClickHouseMigrationFailure = {
  file: string | null;
  journal: string | null;
  error: string;
};

/**
 * The migration step of a deploy (`web/scripts/migrate.mts`) and of a boot: the Postgres
 * migrations, then each ClickHouse migrator in order. A Postgres error throws, so the deploy stops
 * as before. A ClickHouse error does not: it is logged as `clickhouse_migration_failed` with the
 * file and the error text, the later ClickHouse migrators do not run, and the step ends. The app
 * then leaves ClickHouse unused until the journals are complete (`readiness.ts`). Returns the
 * ClickHouse failure, or null. With `clickHouseRequired` (the app's boot and `scripts/migrate.mts`:
 * ClickHouse is the only store of the trace data), a ClickHouse error is logged and then thrown,
 * as a Postgres error is.
 */
export async function runMigrationStep({
  postgres,
  clickhouse,
  clickHouseRequired = false,
  onClickHouseFailure = (failure) =>
    getLogger("clickhouse").error(failure, "clickhouse_migration_failed"),
}: {
  postgres: () => Promise<unknown>;
  clickhouse: readonly (() => Promise<unknown>)[];
  clickHouseRequired?: boolean;
  onClickHouseFailure?: (failure: ClickHouseMigrationFailure) => void;
}): Promise<ClickHouseMigrationFailure | null> {
  await postgres();
  for (const migrate of clickhouse) {
    try {
      await migrate();
    } catch (error) {
      const failure: ClickHouseMigrationFailure = {
        file: error instanceof ClickHouseMigrationError ? error.file : null,
        journal: error instanceof ClickHouseMigrationError ? error.journal : null,
        error: error instanceof Error ? error.message : String(error),
      };
      onClickHouseFailure(failure);
      if (clickHouseRequired) throw error;
      return failure;
    }
  }
  return null;
}

async function readJournal(
  client: ClickHouseClient,
  journal: string,
): Promise<AppliedClickHouseMigration[]> {
  const result = await client.query({
    query: `SELECT name, argMax(checksum, applied_at) AS checksum FROM ${journal} GROUP BY name ORDER BY name`,
    format: "JSONEachRow",
  });
  return result.json<AppliedClickHouseMigration>();
}

/** A name in backquotes, for the database and cluster names that come from the settings. */
export function quoteIdentifier(name: string): string {
  return `\`${name.replaceAll("\\", "\\\\").replaceAll("`", "\\`")}\``;
}
