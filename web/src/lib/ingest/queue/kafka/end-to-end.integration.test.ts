import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { chTestRows } from "@/lib/platform/clickhouse/test-rows";
import { MIGRATIONS_DIR } from "@/lib/platform/db/test-support";
import type { EnvelopeConsumer } from "../port/envelope-queue";
import {
  eventsBody,
  ingestRequest,
  logsBody,
  modelCallBody,
  ORGANIZATION_ID,
  PROJECT_ID,
  SECRET_KEY,
  SECRET_KEY_ID,
  testKafkaClients,
} from "../test-support";

/**
 * The whole path of a self-hoster with Kafka (ADR-0010), in one process as `APP_ROLE=all` runs it: the
 * real routes with `INGEST_KAFKA_WRITE=1` publish the three signals, and the consumer that
 * `instrumentation-node.ts` starts for this role stores them: the trace data in ClickHouse (ADR-0025),
 * the rejects in Postgres. Every setting comes from the environment, as in the self-hosting guide
 * (docs/self-hosting/kafka.md). Needs `TEST_KAFKA_BROKERS`, `TEST_POSTGRES_URL` (a server on which
 * databases can be made) and `TEST_CLICKHOUSE_URL` (the test preload points the app at it).
 */
const brokers = process.env.TEST_KAFKA_BROKERS;
const server = process.env.TEST_POSTGRES_URL;

if (!brokers || !server) {
  test(
    "kafka end to end",
    { skip: "TEST_KAFKA_BROKERS or TEST_POSTGRES_URL is not set" },
    () => undefined,
  );
} else {
  const database = `e2e_${randomUUID().replaceAll("-", "")}`;
  const topic = `ratel-ingest-${randomUUID()}`;
  const admin = new pg.Client({ connectionString: server });
  let pool: pg.Pool;
  let consumer: EnvelopeConsumer | null = null;
  const LANES = {
    off: { projectId: PROJECT_ID, keyId: SECRET_KEY_ID, key: SECRET_KEY, slug: "lane-off" },
    on: {
      projectId: "55555555-5555-4555-8555-555555555555",
      keyId: "66666666-6666-4666-8666-666666666666",
      key: "rtl_secret_lane_on",
      slug: "lane-on",
    },
  };

  before(async () => {
    await admin.connect();
    await admin.query(`create database ${database}`);
    const at = new URL(server);
    at.pathname = `/${database}`;
    pool = new pg.Pool({ connectionString: at.href, max: 4 });
    for (const file of readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      await pool.query(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    }
    // The edition owns the table.
    await pool.query(
      "create table if not exists organizations (id uuid primary key, name text not null, slug text not null unique)",
    );
    await pool.query("insert into organizations (id, name, slug) values ($1, 'Acme', 'acme')", [
      ORGANIZATION_ID,
    ]);
    // A project of its own per lane, so that each run's rows are counted apart.
    for (const { projectId, keyId, key, slug } of Object.values(LANES)) {
      await pool.query(
        "insert into projects (id, organization_id, name, slug) values ($1, $2, $3, $3)",
        [projectId, ORGANIZATION_ID, slug],
      );
      await pool.query(
        "insert into api_keys (id, project_id, key_hash, key_prefix, scopes) values ($1, $2, $3, 'rtl_s', '{*}')",
        [keyId, projectId, createHash("sha256").update(key).digest("hex")],
      );
    }

    // The topics exist before use, as the guide says.
    const { kafka } = await testKafkaClients(brokers.split(","));
    const kafkaAdmin = kafka.admin();
    await kafkaAdmin.connect();
    await kafkaAdmin.createTopics({
      topics: [
        { topic, numPartitions: 3 },
        { topic: `${topic}-dead-letters`, numPartitions: 1 },
      ],
    });
    await kafkaAdmin.disconnect();

    Object.assign(process.env, {
      DATABASE_URL: at.href,
      DATABASE_SSL: "disable",
      APP_ROLE: "all",
      INGEST_QUEUE: "kafka",
      INGEST_KAFKA_BROKERS: brokers,
      INGEST_KAFKA_SECURITY: "plaintext",
      INGEST_KAFKA_TOPICS: topic,
      INGEST_KAFKA_GROUP_ID: `ratel-ingest-${database}`,
      INGEST_KAFKA_DEAD_LETTER_TOPIC: `${topic}-dead-letters`,
      INGEST_KAFKA_WRITE: "1",
      INGEST_KAFKA_WRITE_TOPIC: topic,
    });
    const { resetConfigForTests } = await import("@/config");
    resetConfigForTests();

    // What instrumentation-node.ts does for this role: the consumer, beside the routes.
    const { consumesKafkaIngest } = await import("@/lib/jobs/role");
    assert.equal(consumesKafkaIngest(), true);
    const { startConfiguredIngestConsumer } = await import("@/ingest-consumer");
    consumer = await startConfiguredIngestConsumer();
    assert.ok(consumer);
  });

  after(async () => {
    await consumer?.stop();
    const { resetIngestWriterForTests } = await import("../ingest-writer");
    await resetIngestWriterForTests();
    // `end()` resolves before the sockets close, so the forced drop can still reach one of them.
    pool?.on("error", () => undefined);
    await pool?.end();
    await admin.query(`drop database if exists ${database} with (force)`);
    await admin.end();
  });

  async function count(table: string, projectId: string): Promise<number> {
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from ${table} where project_id = $1`,
      [projectId],
    );
    return rows[0].n;
  }

  /** The rows of a table of the trace data in the test process's ClickHouse. */
  async function chCount(table: string, projectId: string): Promise<number> {
    const [{ n }] = await chTestRows<{ n: number }>(
      `SELECT toInt32(count()) AS n FROM ${table} WHERE toString(project_id) = '${projectId}'`,
    );
    return n;
  }

  async function until(condition: () => Promise<boolean>, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (await condition()) return true;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return false;
  }

  for (const lane of ["off", "on"] as const) {
    test(`one APP_ROLE=all process with the writer on stores the three signals it was sent, with EXPERIMENTAL_INGEST_QUEUE ${lane}`, async () => {
      const { projectId, key } = LANES[lane];
      process.env.EXPERIMENTAL_INGEST_QUEUE = lane === "on" ? "1" : "0";
      const { resetConfigForTests } = await import("@/config");
      resetConfigForTests();

      const traces = await import("@/app/api/v1/traces/route");
      const logs = await import("@/app/api/v1/logs/route");
      const events = await import("@/app/api/v1/events/route");
      const answers = [
        await traces.POST(ingestRequest("traces", { ...modelCallBody(), key }) as never),
        await logs.POST(ingestRequest("logs", logsBody(key)) as never),
        await events.POST(ingestRequest("events", eventsBody(Date.now() - 60_000, key)) as never),
      ];
      const bodies = await Promise.all(answers.map((answer) => answer.json()));
      assert.deepEqual(
        answers.map(({ status }) => status),
        [202, 202, 202],
        JSON.stringify(bodies),
      );
      assert.deepEqual(bodies[0], {});
      assert.deepEqual(bodies[1], {});
      assert.deepEqual(bodies[2].duplicates, 0);
      assert.deepEqual(bodies[2].rejected, []);
      assert.equal(bodies[2].queued, undefined, "the gateway's answer, not ADR-0009's");

      const stored = await until(
        async () =>
          (await chCount("spans", projectId)) > 0 &&
          (await chCount("logs", projectId)) > 0 &&
          (await chCount("trace_events", projectId)) > 0 &&
          (await count("trace_event_rejects", projectId)) > 0,
        60_000,
      );
      assert.ok(stored, "the consumer stored the three signals");
      assert.equal(
        await count("ingest_batches", projectId),
        0,
        "nothing went through ADR-0009's queue",
      );
    });
  }
}
