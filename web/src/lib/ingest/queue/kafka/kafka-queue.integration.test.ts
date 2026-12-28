import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { encodeEnvelope } from "@/lib/ingest/queue/envelope";
import type { RetryPolicy } from "@/lib/ingest/queue/port/settle";
import {
  type DeadLetter,
  envelope,
  type QueueHarness,
  runQueueConformance,
} from "@/lib/ingest/queue/port/test-support/conformance";
import {
  committedOffsets,
  type KafkaTestRecord,
  readKafkaRecords,
  testKafkaClients,
} from "../test-support";
import { createKafkaClient, type KafkaClient } from "./client";
import { createKafkaQueue, type KafkaQueue } from "./kafka-queue";

/**
 * Against a real broker: `TEST_KAFKA_BROKERS` (the CI job `kafka-ingest` starts one). Without
 * it, nothing runs here.
 */
const brokers = process.env.TEST_KAFKA_BROKERS?.split(",");
const PARTITIONS = 3;
const FAST: RetryPolicy = {
  waitsMs: [10, 10, 10, 10],
  outageWaitMs: { first: 10, max: 20 },
};

if (!brokers) {
  test("kafka conformance", { skip: "TEST_KAFKA_BROKERS is not set" }, () => undefined);
} else {
  runQueueConformance("kafka", (policy) => kafkaHarness(brokers, policy), {
    waitMs: 60_000,
    // Long enough for a consumer to join its group.
    quietMs: 3_000,
  });

  test("kafka: an offset is committed only after its handler succeeded", async () => {
    const t = await kafkaHarness(brokers, { ...FAST, waitsMs: [2_000, 10, 10, 10] });
    const queue = await t.open();
    const committed = () => committedOffsets(t.admin, t.groupId, t.topic);
    const steps: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const consumer = queue.consume(
      async (_, { attempt }) => {
        steps.push(`delivery ${attempt}`);
        if (attempt === 1) return { outcome: "retry", reason: "later" };
        await gate;
        return { outcome: "ack" };
      },
      { onSettled: ({ outcome }) => steps.push(outcome) },
    );
    await queue.publish(envelope(t.projectIds[0]));
    await until(() => steps.length === 2);
    assert.equal(await committed(), 0, "not after a failure");
    await until(() => steps.length === 3);
    assert.equal(await committed(), 0, "not while the handler runs");
    release();
    await until(() => steps.length === 4);
    assert.equal(await committed(), 1);
    assert.deepEqual(steps, ["delivery 1", "retry", "delivery 2", "ack"]);
    await consumer.stop();
    await t.close();
  });

  test("kafka: a topic added to or removed from the list is picked up while it runs", async () => {
    const t = await kafkaHarness(brokers, FAST);
    const other = `${t.topic}-other`;
    await t.admin.createTopics({ topics: [{ topic: other, numPartitions: 1 }] });
    let topics = [t.topic];
    const queue = t.openWith({ topics: async () => topics, topicsRefreshMs: 200 });
    const toOther = t.openWith({ topic: other });
    const seen: string[] = [];
    const consumer = queue.consume(async ({ id }) => {
      seen.push(id);
      return { outcome: "ack" };
    });
    const ids = [1, 2, 3].map(() => envelope(t.projectIds[0]));
    await queue.publish(ids[0]);
    await until(() => seen.includes(ids[0].id));

    await toOther.publish(ids[1]);
    topics = [t.topic, other];
    await until(() => seen.includes(ids[1].id));

    topics = [other];
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await queue.publish(ids[2]);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    assert.equal(seen.includes(ids[2].id), false, "a removed topic is not read");
    topics = [];
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    topics = [t.topic];
    await until(() => seen.includes(ids[2].id));
    await consumer.stop();
    await t.close();
  });

  test("kafka: a list with a topic that does not exist is tried again", async () => {
    const t = await kafkaHarness(brokers, FAST);
    const missing = `${t.topic}-missing`;
    const queue = t.openWith({ topics: async () => [missing], topicsRefreshMs: 200 });
    const seen: string[] = [];
    const consumer = queue.consume(async ({ id }) => {
      seen.push(id);
      return { outcome: "ack" };
    });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await t.admin.createTopics({ topics: [{ topic: missing, numPartitions: 1 }] });
    const message = envelope(t.projectIds[0]);
    await t.openWith({ topic: missing }).publish(message);
    await until(() => seen.includes(message.id));
    await consumer.stop();
    await t.close();
  });

  test("kafka: the record's key is the project and its value the frame", async () => {
    const t = await kafkaHarness(brokers, FAST);
    const message = envelope(t.projectIds[0], { body: new Uint8Array(4_000_000).fill(7) });
    await (await t.open()).publish(message);
    const [record] = await readKafkaRecords(t.kafka, t.topic, 1);
    assert.equal(record.key?.toString(), message.projectId);
    assert.deepEqual(record.value, Buffer.from(encodeEnvelope(message)));
    await t.close();
  });

  test("kafka: a broker that cannot be reached fails the publish within ten seconds", async () => {
    const client = await createKafkaClient({
      brokers: ["localhost:1"],
      security: "plaintext",
    });
    const queue = createKafkaQueue(client, {
      topic: "t",
      topics: async () => [],
      groupId: "g",
      deadLetterTopic: "d",
    });
    const startedAt = Date.now();
    await assert.rejects(queue.publish(envelope(randomUUID())));
    assert.ok(Date.now() - startedAt < 10_000);
  });
  test("kafka: a consumer that cannot recover is replaced", async () => {
    // Static membership: a second member with the same instance id fences the first, which then
    // has a fatal error for good.
    const t = await kafkaHarness(brokers, FAST);
    const { client: real } = await testKafkaClients(brokers);
    const member = { "group.instance.id": `member-${randomUUID()}`, "session.timeout.ms": 10_000 };
    // The client's methods read private fields, so each one runs on the client itself.
    let built = 0;
    const asMember = {
      consumer: (config: Parameters<typeof real.consumer>[0]) => {
        built += 1;
        return real.consumer({ ...config, ...member });
      },
      producer: (config: Parameters<typeof real.producer>[0]) => real.producer(config),
    } as unknown as typeof real;
    const queue = createKafkaQueue(asMember, {
      topic: t.topic,
      topics: async () => [t.topic],
      groupId: t.groupId,
      deadLetterTopic: `${t.topic}-dead`,
      policy: FAST,
    });
    const seen: string[] = [];
    const consumer = queue.consume(async ({ id }) => {
      seen.push(id);
      return { outcome: "ack" };
    });
    const first = envelope(t.projectIds[0]);
    await queue.publish(first);
    await until(() => seen.includes(first.id));

    const intruder = real.consumer({
      kafkaJS: { groupId: t.groupId, autoCommit: false, fromBeginning: true },
      ...member,
    });
    await intruder.connect();
    await intruder.subscribe({ topics: [t.topic] });
    await intruder.run({ eachBatchAutoResolve: false, eachBatch: async () => undefined });

    // Fenced at its next heartbeat, the consumer has a fatal error, and the queue builds another,
    // which fences the intruder in turn and reads on.
    await until(() => built === 2, 60_000);
    const second = envelope(t.projectIds[0]);
    await queue.publish(second);
    await until(() => seen.includes(second.id), 60_000);
    await intruder.disconnect().catch(() => undefined);
    await consumer.stop();
    await queue.close();
    await t.close();
  });

  test("kafka: an idle consumer passes the stall check", async () => {
    const t = await kafkaHarness(brokers, FAST);
    const { client } = await testKafkaClients(brokers);
    const counted = countingConsumers(client);
    const queue = createKafkaQueue(counted.kafka, {
      topic: t.topic,
      topics: async () => [t.topic],
      groupId: t.groupId,
      deadLetterTopic: `${t.topic}-dead`,
      policy: FAST,
      stallMs: 4_000,
    });
    const seen: string[] = [];
    const consumer = queue.consume(async ({ id }) => {
      seen.push(id);
      return { outcome: "ack" };
    });
    const first = envelope(t.projectIds[0]);
    await queue.publish(first);
    await until(() => seen.includes(first.id));
    // Four stall times with nothing to read.
    await wait(16_000);
    assert.equal(counted.built(), 1, "the idle consumer is kept");
    await consumer.stop();
    await queue.close();
    await t.close();
  });

  test("kafka: a consumer that stops reading in silence is replaced", async () => {
    const t = await kafkaHarness(brokers, FAST);
    const { client } = await testKafkaClients(brokers);
    // The first consumer drops every batch without a word: records wait and nothing is stored.
    const counted = countingConsumers(client, (n) => n === 1);
    const queue = createKafkaQueue(counted.kafka, {
      topic: t.topic,
      topics: async () => [t.topic],
      groupId: t.groupId,
      deadLetterTopic: `${t.topic}-dead`,
      policy: FAST,
      stallMs: 4_000,
    });
    const seen: string[] = [];
    const consumer = queue.consume(async ({ id }) => {
      seen.push(id);
      return { outcome: "ack" };
    });
    const message = envelope(t.projectIds[0]);
    await queue.publish(message);
    await until(() => counted.built() === 2, 60_000);
    await until(() => seen.includes(message.id), 60_000);
    assert.deepEqual(seen, [message.id]);
    await consumer.stop();
    await queue.close();
    await t.close();
  });
}

/**
 * The client, counting the consumers it builds. A consumer for which `silent` is true drops
 * every batch it gets, as a consumer that stopped without an error would.
 */
function countingConsumers(real: KafkaClient, silent: (n: number) => boolean = () => false) {
  let built = 0;
  const kafka = {
    consumer: (config: Parameters<KafkaClient["consumer"]>[0]) => {
      built += 1;
      const made = real.consumer(config);
      if (silent(built)) {
        // The client's methods read private fields, so each one runs on the client itself.
        const run = made.run.bind(made);
        made.run = (options) => run({ ...options, eachBatch: async () => undefined });
      }
      return made;
    },
    producer: (config: Parameters<KafkaClient["producer"]>[0]) => real.producer(config),
  } as unknown as KafkaClient;
  return { kafka, built: () => built };
}

type KafkaHarness = QueueHarness & {
  kafka: KafkaClient;
  admin: ReturnType<KafkaClient["admin"]>;
  topic: string;
  groupId: string;
  openWith(over: Partial<Parameters<typeof createKafkaQueue>[1]>): KafkaQueue;
};

async function kafkaHarness(brokers: string[], policy: RetryPolicy): Promise<KafkaHarness> {
  const { client, kafka } = await testKafkaClients(brokers);
  const admin = kafka.admin();
  await admin.connect();
  const topic = `ingest-test-${randomUUID()}`;
  const deadLetterTopic = `${topic}-dead`;
  const groupId = `${topic}-group`;
  await admin.createTopics({
    topics: [
      { topic, numPartitions: PARTITIONS },
      { topic: deadLetterTopic, numPartitions: 1 },
    ].map((entry) => ({
      ...entry,
      configEntries: [{ name: "max.message.bytes", value: "8388608" }],
    })),
  });
  const queues: KafkaQueue[] = [];
  const openWith: KafkaHarness["openWith"] = (over) => {
    const queue = createKafkaQueue(client, {
      topic,
      topics: async () => [topic],
      groupId,
      deadLetterTopic,
      policy,
      ...over,
    });
    queues.push(queue);
    return queue;
  };
  return {
    kafka,
    admin,
    topic,
    groupId,
    openWith,
    open: async () => openWith({}),
    publishFrame: async (projectId, frame) => {
      const producer = kafka.producer({ kafkaJS: { acks: -1 } });
      await producer.connect();
      await producer.send({
        topic,
        messages: [{ key: projectId, value: Buffer.from(frame) }],
      });
      await producer.disconnect();
    },
    projectIds: [randomUUID(), randomUUID(), randomUUID()],
    deadLetters: async () => {
      const [{ high }] = await admin.fetchTopicOffsets(deadLetterTopic);
      const count = Number(high);
      const records = count === 0 ? [] : await readKafkaRecords(kafka, deadLetterTopic, count);
      assert.equal(records.length, count, "every dead letter is read");
      return records.map(toDeadLetter);
    },
    close: async () => {
      await Promise.all(queues.map((queue) => queue.close()));
      await admin.disconnect();
    },
  };
}

function toDeadLetter({ value, headers }: KafkaTestRecord): DeadLetter {
  const frame = value ?? Buffer.alloc(0);
  return {
    id: readId(frame),
    frame: new Uint8Array(frame),
    reason: headers.reason,
    deliveries: Number(headers.deliveries),
    firstFailedAt: new Date(headers.first_failed_at),
    lastFailedAt: new Date(headers.last_failed_at),
  };
}

/** The id in the frame's header, also of a newer version. */
function readId(frame: Buffer): string | null {
  return /"id":"([0-9a-f-]{36})"/.exec(frame.toString("latin1"))?.[1] ?? null;
}

async function until(condition: () => boolean, withinMs = 60_000): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
