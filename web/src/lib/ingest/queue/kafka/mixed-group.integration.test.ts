import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { type Kafka, PartitionAssigners } from "kafkajs";
import type { EnvelopeHandler } from "@/lib/ingest/queue/port/envelope-queue";
import { readFrame } from "@/lib/ingest/queue/port/settle";
import { envelope } from "@/lib/ingest/queue/port/test-support/conformance";
import { createKafkaClient, type KafkaClient, type KafkaClientKind } from "./client";
import { createKafkaQueue, type KafkaQueue } from "./kafka-queue";

/**
 * One consumer group with members of both clients, as during a rolling deploy that switches
 * `INGEST_KAFKA_CLIENT` or goes back (ADR-0031). Against a real broker: `TEST_KAFKA_BROKERS`. It
 * needs both clients, so it runs once, in the `confluent` leg of `kafka-ingest`.
 */
const brokers = process.env.TEST_KAFKA_BROKERS?.split(",");
const PARTITIONS = 4;
const MESSAGES = 40;

if (!brokers || process.env.TEST_KAFKA_CLIENT !== "confluent") {
  test(
    "kafka mixed groups",
    { skip: "TEST_KAFKA_BROKERS and TEST_KAFKA_CLIENT=confluent" },
    () => undefined,
  );
} else {
  for (const [first, second] of [
    ["kafkajs", "confluent"],
    ["confluent", "kafkajs"],
  ] as const) {
    test(`kafka: a ${first} member and a ${second} member share one group`, async () => {
      const t = await groupOf(brokers);
      const acked = new Map<string, string[]>();
      const handlerOf =
        (name: string): EnvelopeHandler =>
        async ({ id }) => {
          acked.set(id, [...(acked.get(id) ?? []), name]);
          return { outcome: "ack" };
        };
      const a = (await t.queue(first)).consume(handlerOf(first));
      const warmup = envelope(randomUUID());
      await t.writer.publish(warmup);
      await until(() => acked.has(warmup.id), 60_000);
      const b = (await t.queue(second)).consume(handlerOf(second));
      await until(t.stableWith(2), 60_000);
      const group = await t.group();
      assert.equal(group.protocol, "roundrobin");

      const sent = await t.publishMany(MESSAGES);
      await until(() => sent.every((id) => acked.has(id)), 60_000);
      await wait(2_000);
      for (const id of [warmup.id, ...sent]) {
        assert.equal(acked.get(id)?.length, 1, `${id} acked once`);
      }
      const by = (name: string) => sent.filter((id) => acked.get(id)?.[0] === name).length;
      assert.ok(by(first) > 0 && by(second) > 0, `both members read (${by(first)}, ${by(second)})`);
      assert.equal(await t.committed(), MESSAGES + 1, "every message committed");
      await b.stop();
      await a.stop();
      await t.close();
    });
  }

  test("kafka: a KafkaJS member of the older release shares a group with a new one", async () => {
    const t = await groupOf(brokers);
    const acked = new Map<string, number>();
    const note = (id: string) => acked.set(id, (acked.get(id) ?? 0) + 1);
    // The consumer of the release before this change: KafkaJS's own assigner only.
    const old = t.kafka.consumer({
      groupId: t.groupId,
      partitionAssigners: [PartitionAssigners.roundRobin],
      sessionTimeout: 45_000,
      heartbeatInterval: 3_000,
    });
    await old.connect();
    await old.subscribe({ topics: [t.topic], fromBeginning: true });
    await old.run({
      eachMessage: async ({ message }) => {
        const read = readFrame(message.value ?? Buffer.alloc(0));
        if (read.ok) note(read.envelope.id);
      },
    });
    const queue = await t.queue("kafkajs");
    const current = queue.consume(async ({ id }) => {
      note(id);
      return { outcome: "ack" };
    });
    await until(t.stableWith(2), 60_000);
    const group = await t.group();
    assert.equal(group.protocol, "RoundRobinAssigner");

    const sent = await t.publishMany(MESSAGES);
    await until(() => sent.every((id) => acked.has(id)), 60_000);
    await wait(2_000);
    for (const id of sent) assert.equal(acked.get(id), 1, `${id} read once`);
    await current.stop();
    await old.disconnect();
    await t.close();
  });
}

/** A topic, its group, a writer, and a queue of either client over them. */
async function groupOf(servers: string[]) {
  const harness = await createKafkaClient({ brokers: servers, security: "plaintext" });
  if (harness.kind !== "kafkajs") throw new Error("the harness is KafkaJS");
  const kafka: Kafka = harness.kafka;
  const admin = kafka.admin();
  await admin.connect();
  const topic = `mixed-${randomUUID()}`;
  const groupId = `${topic}-group`;
  await admin.createTopics({
    waitForLeaders: true,
    topics: [
      { topic, numPartitions: PARTITIONS },
      { topic: `${topic}-dead`, numPartitions: 1 },
    ],
  });
  const queues: KafkaQueue[] = [];
  const queue = async (kind: KafkaClientKind) => {
    const client: KafkaClient = await createKafkaClient({
      brokers: servers,
      security: "plaintext",
      client: kind,
    });
    const opened = createKafkaQueue(client, {
      topic,
      topics: async () => [topic],
      groupId,
      deadLetterTopic: `${topic}-dead`,
    });
    queues.push(opened);
    return opened;
  };
  const writer = await queue("kafkajs");
  return {
    kafka,
    topic,
    groupId,
    queue,
    writer,
    /** Messages of many projects, so that every partition gets some. */
    async publishMany(count: number) {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const message = envelope(randomUUID());
        await writer.publish(message);
        ids.push(message.id);
      }
      return ids;
    },
    group: async () => (await admin.describeGroups([groupId])).groups[0],
    /** The group has these members and no rebalance under way. */
    stableWith: (members: number) => async () => {
      const group = (await admin.describeGroups([groupId])).groups[0];
      return group.state === "Stable" && group.members.length === members;
    },
    async committed() {
      const [{ partitions }] = await admin.fetchOffsets({ groupId, topics: [topic] });
      return partitions.reduce((sum, { offset }) => sum + Math.max(0, Number(offset)), 0);
    },
    async close() {
      for (const opened of queues) await opened.close();
      await admin.deleteTopics({ topics: [topic, `${topic}-dead`] }).catch(() => undefined);
      await admin.disconnect();
    },
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean | Promise<boolean>, withinMs = 30_000) {
  const deadline = Date.now() + withinMs;
  while (!(await condition())) {
    assert.ok(Date.now() < deadline, "timed out");
    await wait(100);
  }
}
