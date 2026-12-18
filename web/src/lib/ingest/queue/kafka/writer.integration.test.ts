import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { resetConfigForTests } from "@/config";
import { loadFixture } from "@/lib/ledger/turns/real-fixtures";
import { decodeEnvelope, type Envelope } from "../envelope";
import { ingestWriterRouteDeps, resetIngestWriterForTests } from "../ingest-writer";
import type { EnvelopeHandler } from "../port/envelope-queue";
import {
  type Deployment,
  deploymentOver,
  dumpTables,
  envelopeHandler,
  eventsBody,
  FAST_POLICY,
  type IngestBody,
  ingestEvents,
  ingestLogs,
  ingestThroughWriter,
  ingestTraces,
  killableClient,
  logsBody,
  modelCallBody,
  PROJECT_ID,
  SHARED_KEY,
  setupDeployment,
  testKafkaClientKind,
  testKafkaClients,
} from "../test-support";
import { createKafkaQueue } from "./kafka-queue";

/**
 * The three ingest routes with the writer on (`INGEST_KAFKA_WRITE=1`, ADR-0010) against a real broker, wired as
 * the app wires them: what they publish is on the topic, keyed by project, and the existing consumer stores
 * what a direct send stores, in order, once. Needs `TEST_KAFKA_BROKERS`; without it nothing runs here.
 */
const brokers = process.env.TEST_KAFKA_BROKERS?.split(",");
const REAL = join(import.meta.dirname, "../../otlp/__fixtures__/real");
const FIXTURES = readdirSync(REAL, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => name);

const gzipped = (body: IngestBody): IngestBody => ({
  ...body,
  bytes: new Uint8Array(gzipSync(body.bytes)),
  contentEncoding: "gzip",
});

interface SentOtlp {
  traces: IngestBody[];
  logs: IngestBody[];
  events: IngestBody[];
}
const AT = Date.now() - 60_000;

const EVERYTHING: SentOtlp = {
  traces: [...FIXTURES.flatMap((name) => loadFixture(name)), gzipped(modelCallBody())],
  logs: [logsBody(), gzipped(logsBody(SHARED_KEY))],
  events: [eventsBody(AT), eventsBody(AT, SHARED_KEY)],
};

const SOME: SentOtlp = {
  traces: ["vercel-ai", "mcp-python-fastmcp", "pydantic-ai"].flatMap((name) => loadFixture(name)),
  logs: [logsBody()],
  events: [eventsBody(AT)],
};

async function direct(sent: SentOtlp) {
  const deployment = await setupDeployment();
  await ingestTraces(deployment, sent.traces);
  await ingestLogs(deployment, sent.logs);
  await ingestEvents(deployment, sent.events);
  const tables = await tablesOf(deployment);
  // The trace rows come from ClickHouse: a dump without them would compare nothing.
  for (const table of ["otel_spans", "otel_logs", "trace_events"])
    assert.ok(tables[table].length > 0, `a direct send stores ${table} in ClickHouse`);
  await deployment.client.close();
  return tables;
}

async function tablesOf(deployment: Deployment): Promise<Record<string, string[]>> {
  const { test_event_usage: _usage, ...dump } = await dumpTables(deployment);
  dump.otel_logs = dump.otel_logs.map((row) =>
    row.includes('"ratel.note"') ? row.replace(/"occurred_at":"[^"]+"/, "") : row,
  );
  return dump;
}

async function batchesQueued({ client }: Deployment): Promise<number> {
  const { rows } = await client.query<{ n: number }>(
    "select count(*)::int as n from ingest_batches",
  );
  return rows[0].n;
}

/** A topic of its own, and the writer configured onto it as `INGEST_KAFKA_WRITE=1` does. */
async function broker(servers: string[]) {
  const { client, kafka } = await testKafkaClients(servers);
  const admin = kafka.admin();
  await admin.connect();
  const topic = `writer-${randomUUID()}`;
  const groupId = `writer.${topic}`;
  await admin.createTopics({
    topics: [
      { topic, numPartitions: 3 },
      { topic: `${topic}.dead`, numPartitions: 1 },
    ],
  });
  process.env.INGEST_KAFKA_WRITE = "1";
  process.env.INGEST_KAFKA_BROKERS = servers.join(",");
  process.env.INGEST_KAFKA_CLIENT = testKafkaClientKind();
  process.env.INGEST_KAFKA_WRITE_TOPIC = topic;
  resetConfigForTests();
  await resetIngestWriterForTests();

  const open = () =>
    createKafkaQueue(client, {
      topic,
      topics: async () => [topic],
      groupId,
      deadLetterTopic: `${topic}.dead`,
      policy: FAST_POLICY,
    });
  const offsets = async (name: string) =>
    (await admin.fetchTopicOffsets(name)).reduce((n, p) => n + Number(p.high), 0);
  const committed = async () =>
    (await admin.fetchOffsets({ groupId, topics: [topic] }))[0].partitions.reduce(
      (n, p) => n + Math.max(0, Number(p.offset)),
      0,
    );
  /** Every record on the topic, with its key, in partition order. */
  const records = async () => {
    const consumer = kafka.consumer({ groupId: `peek-${randomUUID()}` });
    await consumer.connect();
    await consumer.subscribe({ topic, fromBeginning: true });
    const total = await offsets(topic);
    const seen: { key: string; envelope: Envelope; partition: number }[] = [];
    await new Promise<void>((resolve, reject) => {
      consumer
        .run({
          eachMessage: async ({ message, partition }) => {
            seen.push({
              key: message.key?.toString() ?? "",
              envelope: decodeEnvelope(message.value ?? new Uint8Array()),
              partition,
            });
            if (seen.length === total) resolve();
          },
        })
        .catch(reject);
    });
    await consumer.disconnect();
    return seen;
  };
  const close = async () => {
    await resetIngestWriterForTests();
    for (const key of [
      "INGEST_KAFKA_WRITE",
      "INGEST_KAFKA_BROKERS",
      "INGEST_KAFKA_CLIENT",
      "INGEST_KAFKA_WRITE_TOPIC",
    ])
      delete process.env[key];
    resetConfigForTests();
    await admin.disconnect();
  };
  return { topic, open, offsets, committed, records, close };
}

type Broker = Awaited<ReturnType<typeof broker>>;

async function until(condition: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

async function readToEnd(t: Broker, handler: EnvelopeHandler): Promise<void> {
  const queue = t.open();
  const consumer = queue.consume(handler);
  const end = await t.offsets(t.topic);
  assert.ok(await until(async () => (await t.committed()) === end, 90_000), "not at the end");
  await consumer.stop();
  await queue.close();
}

if (!brokers) {
  test("kafka writer", { skip: "TEST_KAFKA_BROKERS is not set" }, () => undefined);
} else {
  for (const lane of [false, true]) {
    const flag = `EXPERIMENTAL_INGEST_QUEUE ${lane ? "on" : "off"}`;

    test(`every fixture export is on the topic as a valid envelope keyed by project, and is stored as a direct send stores it, with ${flag}`, async () => {
      const expected = await direct(EVERYTHING);
      const t = await broker(brokers);
      const target = await setupDeployment();
      const answers = await ingestThroughWriter(target, EVERYTHING, ingestWriterRouteDeps(), lane);
      assert.deepEqual(
        answers.map(({ status }) => status),
        answers.map(() => 202),
      );
      assert.equal(await batchesQueued(target), 0, "nothing goes into ingest_batches");

      const records = await t.records();
      assert.equal(
        records.length,
        EVERYTHING.traces.length + EVERYTHING.logs.length + EVERYTHING.events.length,
      );
      for (const { key, envelope } of records) {
        assert.equal(key, PROJECT_ID);
        assert.equal(envelope.projectId, PROJECT_ID);
      }

      await readToEnd(t, envelopeHandler(target));
      assert.deepEqual(await tablesOf(target), expected);
      assert.ok(expected.otel_spans.length > 50 && expected.trace_events.length > 5);
      assert.ok(expected.trace_event_rejects.length > 0);
      assert.equal(await t.offsets(`${t.topic}.dead`), 0, "nothing is dead-lettered");
      await target.client.close();
      await t.close();
    });

    test(`200 requests of one project are stored in the order sent, with ${flag}`, async () => {
      const t = await broker(brokers);
      const target = await setupDeployment();
      const sent = Array.from({ length: 200 }, (_, i) =>
        modelCallBody(`${1763632800 + i}000000000`),
      );
      await ingestThroughWriter(
        target,
        { traces: sent, logs: [], events: [] },
        ingestWriterRouteDeps(),
        lane,
      );
      const records = await t.records();
      assert.equal(
        new Set(records.map(({ partition }) => partition)).size,
        1,
        "one partition per project",
      );

      const stored: string[] = [];
      const store = envelopeHandler(target);
      await readToEnd(t, async (envelope, delivery) => {
        const result = await store(envelope, delivery);
        stored.push(Buffer.from(envelope.body).toString("base64"));
        return result;
      });
      assert.deepEqual(
        stored,
        sent.map(({ bytes }) => Buffer.from(bytes).toString("base64")),
      );
      await target.client.close();
      await t.close();
    });

    test(`a killed and restarted consumer stores no row twice, with ${flag}`, async () => {
      const expected = await direct(SOME);
      const t = await broker(brokers);
      const target = await setupDeployment();
      await ingestThroughWriter(target, SOME, ingestWriterRouteDeps(), lane);

      let killed = 0;
      for (const at of [3, 17, 38, 61]) {
        const connection = killableClient(target.client, at);
        const store = envelopeHandler(deploymentOver(connection.client));
        const queue = t.open();
        const consumer = queue.consume(async (envelope, delivery) => {
          const result = await store(envelope, delivery);
          return connection.dead() ? { outcome: "outage", reason: "the process is gone" } : result;
        });
        if (await until(() => connection.dead(), 30_000)) killed += 1;
        await consumer.stop();
        await queue.close();
      }
      assert.equal(killed, 4);
      await readToEnd(t, envelopeHandler(target));
      assert.deepEqual(await tablesOf(target), expected);
      assert.equal(await t.offsets(`${t.topic}.dead`), 0);
      await target.client.close();
      await t.close();
    });
  }
}
