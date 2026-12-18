import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, test } from "node:test";
import { resetConfigForTests } from "@/config";
import { ingestQueue, resetIngestQueueForTests } from "./ingest-queue";

const { cache } = createRequire(import.meta.url);
const loaded = (name: string) =>
  Object.keys(cache).some((file) => file.includes(`/node_modules/${name}/`));

function configure(env: Record<string, string>): void {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("INGEST_")) delete process.env[key];
  }
  Object.assign(process.env, env);
  resetConfigForTests();
  resetIngestQueueForTests();
}

afterEach(() => configure({}));

// Order matters: what a process has loaded stays loaded.
test("without INGEST_QUEUE there is no queue, and no driver loads", async () => {
  configure({});
  assert.equal(await ingestQueue(), null);
  assert.equal(loaded("kafkajs"), false);
});

test("the Kafka driver loads when it is the configured one", async () => {
  configure({ INGEST_QUEUE: "kafka" });
  await assert.rejects(ingestQueue(), /needs INGEST_KAFKA_BROKERS/);
  configure({ INGEST_QUEUE: "kafka", INGEST_KAFKA_BROKERS: "a:9092, b:9092" });
  assert.ok(await ingestQueue());
  assert.equal(loaded("kafkajs"), true);
  assert.equal(loaded("aws-msk-iam-sasl-signer-js"), false, "only with IAM");
  assert.equal(
    loaded("@confluentinc/kafka-javascript"),
    false,
    "only with INGEST_KAFKA_CLIENT=confluent",
  );
});

test("a group per topic needs a dead-letter topic per topic", async () => {
  configure({
    INGEST_QUEUE: "kafka",
    INGEST_KAFKA_BROKERS: "a:9092",
    INGEST_KAFKA_GROUP_ID: "ratel-ingest.{topic}",
  });
  await assert.rejects(ingestQueue(), /must both hold \{topic\}/);
});

test("the IAM login needs its region", async () => {
  const kafka = {
    INGEST_QUEUE: "kafka",
    INGEST_KAFKA_BROKERS: "a:9098",
    INGEST_KAFKA_SECURITY: "iam",
  };
  configure(kafka);
  await assert.rejects(ingestQueue(), /needs INGEST_KAFKA_REGION/);
  configure({ ...kafka, INGEST_KAFKA_REGION: "eu-central-1" });
  assert.ok(await ingestQueue());
  assert.equal(loaded("aws-msk-iam-sasl-signer-js"), true);
});

test("the confluent client loads only when INGEST_KAFKA_CLIENT names it", async () => {
  configure({ INGEST_QUEUE: "kafka", INGEST_KAFKA_BROKERS: "a:9092" });
  assert.ok(await ingestQueue());
  assert.equal(loaded("@confluentinc/kafka-javascript"), false);
  configure({
    INGEST_QUEUE: "kafka",
    INGEST_KAFKA_BROKERS: "a:9092",
    INGEST_KAFKA_CLIENT: "confluent",
  });
  assert.ok(await ingestQueue());
  assert.equal(loaded("@confluentinc/kafka-javascript"), true);
});
