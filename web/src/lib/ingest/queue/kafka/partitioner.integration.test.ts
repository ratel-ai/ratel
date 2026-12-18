import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Kafka } from "kafkajs";
import { envelope } from "@/lib/ingest/queue/port/test-support/conformance";
import { testKafkaClients } from "../test-support";
import { createKafkaClient, type KafkaClientKind } from "./client";
import { createKafkaWriter } from "./kafka-queue";

/**
 * Both clients put a project in the same partition (ADR-0031), so a project's order holds while the
 * clients are switched, and next to the gateway. Against a real broker: `TEST_KAFKA_BROKERS`.
 */
const brokers = process.env.TEST_KAFKA_BROKERS?.split(",");
const PARTITIONS = 12;
const PROJECTS = 100;

if (!brokers) {
  test("kafka partitioner", { skip: "TEST_KAFKA_BROKERS is not set" }, () => undefined);
} else {
  test("kafka: a project lands in the same partition with kafkajs and confluent", async () => {
    const { kafka } = await testKafkaClients(brokers);
    const projects = Array.from({ length: PROJECTS }, () => randomUUID());
    const placed = async (kind: KafkaClientKind) => {
      const topic = `partitioner-${kind}-${randomUUID()}`;
      const admin = kafka.admin();
      await admin.connect();
      await admin.createTopics({
        waitForLeaders: true,
        topics: [{ topic, numPartitions: PARTITIONS }],
      });
      await admin.disconnect();
      const writer = createKafkaWriter(
        await createKafkaClient({ brokers, security: "plaintext", client: kind }),
      );
      for (const projectId of projects) {
        await writer.publish(topic, { ...envelope(randomUUID()), projectId });
      }
      await writer.close();
      return partitionsOf(kafka, topic, projects.length);
    };
    const kafkajs = await placed("kafkajs");
    const confluent = await placed("confluent");
    assert.equal(kafkajs.size, PROJECTS);
    assert.ok(new Set(kafkajs.values()).size > 1, "the keys spread over the partitions");
    assert.deepEqual(confluent, kafkajs);
  });
}

/** The partition of each record key of a topic. */
async function partitionsOf(kafka: Kafka, topic: string, count: number) {
  const placed = new Map<string, number>();
  const consumer = kafka.consumer({ groupId: `reader-${randomUUID()}` });
  await consumer.connect();
  await consumer.subscribe({ topics: [topic], fromBeginning: true });
  await consumer.run({
    eachMessage: async ({ partition, message }) => {
      placed.set(message.key?.toString() ?? "", partition);
    },
  });
  const deadline = Date.now() + 30_000;
  while (placed.size < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await consumer.disconnect();
  return new Map([...placed].sort(([a], [b]) => a.localeCompare(b)));
}
