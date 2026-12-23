import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { envelope } from "@/lib/ingest/queue/port/test-support/conformance";
import { readKafkaRecords, testKafkaClients } from "../test-support";
import { createKafkaWriter } from "./kafka-queue";

/**
 * The writer puts a project in the partition of the Java client's hash, as the gateway's franz-go
 * does, so a project's records keep their order whoever writes them (ADR-0031). Against a real
 * broker: `TEST_KAFKA_BROKERS`.
 */
const brokers = process.env.TEST_KAFKA_BROKERS?.split(",");
const PARTITIONS = 12;
const PROJECTS = 100;

if (!brokers) {
  test("kafka partitioner", { skip: "TEST_KAFKA_BROKERS is not set" }, () => undefined);
} else {
  test("kafka: a project lands in the partition of the Java client's hash", async () => {
    const { client, kafka } = await testKafkaClients(brokers);
    const projects = Array.from({ length: PROJECTS }, () => randomUUID());
    const topic = `partitioner-${randomUUID()}`;
    const admin = kafka.admin();
    await admin.connect();
    await admin.createTopics({ topics: [{ topic, numPartitions: PARTITIONS }] });
    await admin.disconnect();
    const writer = createKafkaWriter(client);
    for (const projectId of projects) {
      await writer.publish(topic, { ...envelope(randomUUID()), projectId });
    }
    await writer.close();
    const records = await readKafkaRecords(kafka, topic, PROJECTS);
    assert.equal(records.length, PROJECTS);
    const placed = new Map(records.map((r) => [r.key?.toString() ?? "", r.partition]));
    const expected = new Map(projects.map((p) => [p, javaPartition(p, PARTITIONS)]));
    assert.ok(new Set(placed.values()).size > 1, "the keys spread over the partitions");
    assert.deepEqual(sorted(placed), sorted(expected));
  });
}

test("the Java client's hash of known keys", () => {
  // Values of org.apache.kafka.common.utils.Utils.murmur2 (its own test suite).
  assert.equal(murmur2(Buffer.from("21")), -973932308);
  assert.equal(murmur2(Buffer.from("foobar")), -790332482);
  assert.equal(murmur2(Buffer.from("a-little-bit-long-string")), -985981536);
});

const sorted = (map: Map<string, number>) =>
  new Map([...map].sort(([a], [b]) => a.localeCompare(b)));

/** The Java client's default partition of a key: `toPositive(murmur2(key)) % partitions`. */
function javaPartition(key: string, partitions: number): number {
  return (murmur2(Buffer.from(key)) & 0x7fffffff) % partitions;
}

/** Kafka's murmur2 (`Utils.murmur2`), as a signed 32-bit integer. */
function murmur2(data: Buffer): number {
  const m = 0x5bd1e995;
  const r = 24;
  const length = data.length;
  let h = 0x9747b28c ^ length;
  const quarter = length >> 2;
  for (let i = 0; i < quarter; i++) {
    const at = i * 4;
    let k = data[at] | (data[at + 1] << 8) | (data[at + 2] << 16) | (data[at + 3] << 24);
    k = Math.imul(k, m);
    k ^= k >>> r;
    k = Math.imul(k, m);
    h = Math.imul(h, m);
    h ^= k;
  }
  const rest = quarter * 4;
  switch (length & 3) {
    // biome-ignore lint/suspicious/noFallthroughSwitchClause: murmur2 falls through by design
    case 3:
      h ^= data[rest + 2] << 16;
    // biome-ignore lint/suspicious/noFallthroughSwitchClause: murmur2 falls through by design
    case 2:
      h ^= data[rest + 1] << 8;
    case 1:
      h ^= data[rest];
      h = Math.imul(h, m);
  }
  h ^= h >>> 13;
  h = Math.imul(h, m);
  h ^= h >>> 15;
  return h | 0;
}
