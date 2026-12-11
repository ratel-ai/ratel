import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { type ConfigOverride, resolveConfig } from "@/config";
import { OSS_EDITION } from "@/lib/composition/ports";
import "@/lib/ingest/otlp/clickhouse-write";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import { clickHouseOperations } from "@/lib/mcp/operations/monitoring/clickhouse";
import { clickHouseReadyForRql, openClickHouse } from "@/lib/platform/clickhouse/client";
import {
  CLICKHOUSE_MIGRATIONS_DIR,
  JOURNAL_TABLE,
  quoteIdentifier,
  runClickHouseMigrations,
  runMigrationStep,
} from "@/lib/platform/clickhouse/migrate";
import { checkClickHouseMigrations } from "@/lib/platform/clickhouse/readiness";
import {
  CLICKHOUSE_SKIP,
  setClickHouseForWrites,
  testClickHouseSettings,
} from "@/lib/platform/clickhouse/test-support";
import { clickHouseWritesEnabled } from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { deploymentCanRun } from "@/lib/platform/experimental-features";
import { RQL_CLICKHOUSE_TABLES } from "../clickhouse/access";
import { migrateRqlClickHouse } from "../clickhouse/migrate";
import { chooseRqlEngine } from "../engine";
import { createRqlTestClickHouse, type RqlTestClickHouse } from "./clickhouse-support";

/**
 * A ClickHouse fault cannot stop a deploy (ADR-0025): the migration step logs a refused statement
 * and ends with success after the Postgres migrations, and the app leaves a ClickHouse whose
 * journals lack a file unused (no write, RQL on Postgres) until a new start finds them complete.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const SUBJECT = { organizationId: ORG, projectId: P };
type Db = ReturnType<typeof getDb>;

let ch: RqlTestClickHouse;
let folder: string;

before(async () => {
  if (skip) return;
  ch = await createRqlTestClickHouse();
  folder = mkdtempSync(join(tmpdir(), "ratel-ch-migrations-"));
});

after(async () => {
  if (skip) return;
  rmSync(folder, { recursive: true, force: true });
  await ch.drop();
});

test("a ClickHouse that refuses a statement: the step logs clickhouse_migration_failed, applies Postgres and succeeds", {
  skip,
}, async () => {
  // The real files, then one whose statement ClickHouse refuses.
  for (const file of readdirSync(CLICKHOUSE_MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"))) {
    copyFileSync(join(CLICKHOUSE_MIGRATIONS_DIR, file), join(folder, file));
  }
  writeFileSync(join(folder, "9999_refused.sql"), "SELECT throwIf(1, 'refused by the test');\n");
  const settings = testClickHouseSettings(`ratel_test_refused_${Date.now()}`);
  const logged: unknown[] = [];
  let pg: Awaited<ReturnType<typeof createMigratedPGlite>> | undefined;
  let rqlRan = false;
  try {
    const failure = await runMigrationStep({
      postgres: async () => {
        pg = await createMigratedPGlite();
      },
      clickhouse: [
        () => runClickHouseMigrations({ settings, migrationsFolder: folder, log: () => undefined }),
        async () => {
          rqlRan = true;
        },
      ],
      onClickHouseFailure: (fault) =>
        logged.push({ event: "clickhouse_migration_failed", ...fault }),
    });
    assert.equal(failure?.file, "9999_refused");
    assert.match(failure?.error ?? "", /refused by the test/);
    assert.deepEqual(logged, [{ event: "clickhouse_migration_failed", ...failure }]);
    assert.equal(rqlRan, false, "the later ClickHouse migrators wait for the next deploy");
    // The Postgres migrations ran: their tables are there.
    const projects = await pg?.query("select count(*)::int as n from projects");
    assert.deepEqual(projects?.rows, [{ n: 0 }]);
  } finally {
    await pg?.close();
    const admin = await openClickHouse(settings, { database: null });
    await admin.command({
      query: `DROP DATABASE IF EXISTS ${quoteIdentifier(settings.database)}`,
    });
    await admin.close();
  }
});

test("a Postgres migration error still fails the step, and ClickHouse is not migrated", async () => {
  let clickHouseRan = false;
  await assert.rejects(
    runMigrationStep({
      postgres: async () => {
        throw new Error("relation already exists");
      },
      clickhouse: [
        async () => {
          clickHouseRan = true;
        },
      ],
      onClickHouseFailure: () => assert.fail("not a ClickHouse failure"),
    }),
    /relation already exists/,
  );
  assert.equal(clickHouseRan, false);
});

test("a journal that lacks a file: no ClickHouse write, RQL on Postgres, the status names it; after the migration a new start uses ClickHouse", {
  skip,
}, async () => {
  const db = await setup();
  const settings = { ...ch.telemetry.settings, rqlUser: ch.user, rqlPassword: ch.password };
  const restore = await setClickHouseForWrites(settings);
  const missing = lastFile(CLICKHOUSE_MIGRATIONS_DIR);
  try {
    await ch.telemetry.client.command({
      query: `DELETE FROM ${JOURNAL_TABLE} WHERE name = {name:String}`,
      query_params: { name: missing },
      clickhouse_settings: { mutations_sync: "2" },
    });
    // The start of a process: it checks the journals.
    await checkClickHouseMigrations(settings);

    assert.equal(clickHouseWritesEnabled(), false);
    await insertOtelSpans(P, [span(1)], db);
    assert.equal(await spansInClickHouse(), 0, "no ClickHouse write");
    const config = rqlConfig(settings);
    assert.equal(clickHouseReadyForRql(config.config), false);
    assert.equal(deploymentCanRun("rqlClickhouse", config.config), false);
    assert.equal(deploymentCanRun("rqlClickhouseShadow", config.config), false);
    assert.equal(await chooseRqlEngine(run(), SUBJECT, config), "postgres");
    const status = (await statusOp(db).execute({ projectId: P } as never, { projectId: P })) as {
      data: { migrations: { ready: boolean; missing: { journal: string; file: string }[] } };
    };
    assert.equal(status.data.migrations.ready, false);
    assert.deepEqual(status.data.migrations.missing, [{ journal: JOURNAL_TABLE, file: missing }]);

    // The next deploy applies it; the next start of the same code uses ClickHouse.
    await runClickHouseMigrations({ settings, log: () => undefined });
    await migrateRqlClickHouse({ settings, rqlDatabase: ch.rqlDatabase, log: () => undefined });
    await checkClickHouseMigrations(settings);

    assert.equal(clickHouseWritesEnabled(), true);
    await insertOtelSpans(P, [span(2)], db);
    assert.equal(await spansInClickHouse(), 1, "the new span is written to ClickHouse");
    assert.equal(clickHouseReadyForRql(config.config), true);
    assert.equal(await chooseRqlEngine(run(), SUBJECT, config), "clickhouse");
    const ready = (await statusOp(db).execute({ projectId: P } as never, { projectId: P })) as {
      data: { migrations: { ready: boolean; missing: unknown[] } };
    };
    assert.deepEqual(
      { ready: ready.data.migrations.ready, missing: ready.data.migrations.missing },
      { ready: true, missing: [] },
    );
  } finally {
    await restore();
  }
});

function lastFile(dir: string): string {
  const files = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  return (files[files.length - 1] as string).slice(0, -".sql".length);
}

function statusOp(db: Db) {
  const op = clickHouseOperations({ db: () => db }).find(
    (candidate) => candidate.id === "get_clickhouse_sync_status",
  );
  assert.ok(op);
  return op;
}

function rqlConfig(settings: ReturnType<typeof testClickHouseSettings>) {
  const config = resolveConfig({
    override: {
      flags: { rqlClickhouse: true },
      telemetry: { clickhouse: settings },
    } as ConfigOverride,
  });
  return { config, flags: { config, edition: OSS_EDITION, port: undefined, decisions: undefined } };
}

/** A checked run on `traces`, a table that RQL runs on ClickHouse when the switch is on. */
function run(): Parameters<typeof chooseRqlEngine>[0] {
  assert.ok(RQL_CLICKHOUSE_TABLES.includes("traces"));
  return { table: "traces", alert: false, checked: true };
}

async function spansInClickHouse(): Promise<number> {
  const result = await ch.telemetry.client.query({
    query: "SELECT count() AS n FROM spans FINAL WHERE project_id = {p:String}",
    query_params: { p: P },
    format: "JSONEachRow",
  });
  return Number(((await result.json()) as { n: string }[])[0]?.n);
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  return drizzle(client, { schema }) as unknown as Db;
}

function span(n: number) {
  const startedAt = new Date(Date.UTC(2026, 11, 1, 10, 0, n));
  return {
    id: `00000000-0000-8000-8000-${n.toString(16).padStart(12, "0")}`,
    projectId: P,
    receivedAt: startedAt,
    traceId: `t${n}`,
    spanId: n.toString(16).padStart(16, "0"),
    parentSpanId: null,
    name: "agent.run",
    kind: 1,
    spanClass: "other",
    startedAt,
    endedAt: new Date(startedAt.getTime() + 100),
    durationMs: 100,
    statusCode: 1,
    attributes: {},
  };
}
