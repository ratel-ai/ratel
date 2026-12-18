import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { KafkaJS as Confluent } from "@confluentinc/kafka-javascript";
import { envelope } from "@/lib/ingest/queue/port/test-support/conformance";
import { createKafkaQueue, FATAL, readPartitionOffsets } from "./kafka-queue";

/**
 * How the queue notices that a consumer of the new client cannot go on (ADR-0031), without a
 * broker: the client's fatal error line, and a consumer that stops without one.
 */

test("the fatal text is librdkafka's text of ERR__FATAL in the installed client", () => {
  // The client passes its logger the text only, so the text stands for the code.
  const LibrdKafkaError = createRequire(import.meta.url)(
    "@confluentinc/kafka-javascript/lib/error",
  ) as ((code: number) => { message: string }) & { codes: Record<string, number> };
  assert.equal(LibrdKafkaError.codes.ERR__FATAL, -150);
  assert.equal(LibrdKafkaError(LibrdKafkaError.codes.ERR__FATAL).message, FATAL);
});

test("a fatal error line of the new client replaces its consumer", async () => {
  const fake = fakeConfluent();
  const consumer = queueOf(fake).consume(async () => ({ outcome: "ack" }));
  await until(() => fake.consumers.length === 1 && fake.consumers[0].running);
  // The line the client logs on each poll after a fenced member's fatal error.
  fake.consumers[0].logger.error(
    `Consumer encountered error while consuming. Retrying. Error details: KafkaJSError: ${FATAL} : Error: ${FATAL}`,
  );
  await until(() => fake.consumers.length === 2 && fake.consumers[1].running);
  assert.ok(fake.consumers[0].disconnected, "the failed consumer leaves the group");
  await consumer.stop();
});

test("a consumer with records waiting and no progress for the stall time is replaced", async () => {
  const fake = fakeConfluent({ high: 5, committed: 2 });
  const consumer = queueOf(fake, { stallMs: 1_000 }).consume(async () => ({ outcome: "ack" }));
  await until(() => fake.consumers.length === 2, 10_000);
  assert.ok(fake.consumers[0].disconnected);
  await consumer.stop();
});

test("a consumer with no commit yet reads from the start: records there are waiting", async () => {
  const fake = fakeConfluent({ high: 3, committed: -1001 });
  const consumer = queueOf(fake, { stallMs: 1_000 }).consume(async () => ({ outcome: "ack" }));
  await until(() => fake.consumers.length === 2, 10_000);
  await consumer.stop();
});

test("a consumer with nothing waiting, or with no statistics yet, is kept", async () => {
  for (const ends of [
    { high: 2, committed: 2 },
    { high: 0, committed: -1001 },
    "no statistics",
  ] as const) {
    const fake = fakeConfluent(ends);
    const consumer = queueOf(fake, { stallMs: 1_000 }).consume(async () => ({ outcome: "ack" }));
    await until(() => fake.consumers[0]?.running);
    await wait(3_500);
    assert.equal(fake.consumers.length, 1, `kept with ${JSON.stringify(ends)}`);
    await consumer.stop();
  }
});

test("a consumer whose records are delivered is not stalled", async () => {
  const fake = fakeConfluent({ high: 5, committed: 2 });
  const delivered: string[] = [];
  const consumer = queueOf(fake, { stallMs: 1_000 }).consume(async ({ id }) => {
    delivered.push(id);
    return { outcome: "ack" };
  });
  await until(() => fake.consumers[0]?.running);
  const deadline = Date.now() + 3_500;
  while (Date.now() < deadline) {
    await fake.consumers[0].deliver(envelope("0d1f7a3c-5b1e-4c6a-9f00-0000000000c1"));
    await wait(200);
  }
  assert.equal(fake.consumers.length, 1);
  assert.ok(delivered.length > 10);
  await consumer.stop();
});

test("the statistics give each partition's offsets, without librdkafka's partition -1", () => {
  const into = new Map();
  readPartitionOffsets(
    JSON.stringify({
      topics: {
        t: {
          partitions: {
            "0": { hi_offset: 7, lo_offset: 2, committed_offset: 5 },
            "-1": { hi_offset: -1, lo_offset: -1, committed_offset: -1001 },
          },
        },
      },
    }),
    into,
  );
  assert.deepEqual([...into], [["t:0", { high: 7, low: 2, committed: 5 }]]);
});

/** librdkafka's last figures for partition t/0; -1001 is "no commit". */
type Ends = { high: number; committed: number } | "no statistics";

interface FakeConsumer {
  logger: Confluent.Logger;
  running: boolean;
  disconnected: boolean;
  deliver(message: ReturnType<typeof envelope>): Promise<void>;
}

/** The new client's consumer, as far as the queue uses it, over one partition. */
function fakeConfluent(ends: Ends = { high: 0, committed: -1001 }) {
  const consumers: FakeConsumer[] = [];
  let offset = 0;
  const kafka = {
    consumer(config: {
      kafkaJS: { logger: Confluent.Logger };
      stats_cb: (stats: { message: string }) => void;
    }) {
      let eachBatch: ((payload: unknown) => Promise<void>) | undefined;
      const fake: FakeConsumer = {
        logger: config.kafkaJS.logger,
        running: false,
        disconnected: false,
        async deliver(message) {
          const { encodeEnvelope } = await import("@/lib/ingest/queue/envelope");
          const at = String(offset++);
          await eachBatch?.({
            batch: {
              topic: "t",
              partition: 0,
              messages: [
                {
                  key: Buffer.from(message.projectId),
                  value: Buffer.from(encodeEnvelope(message)),
                  offset: at,
                },
              ],
            },
            heartbeat: async () => undefined,
            isRunning: () => !fake.disconnected,
            isStale: () => false,
            resolveOffset: () => undefined,
          });
        },
      };
      consumers.push(fake);
      return {
        connect: async () => undefined,
        subscribe: async () => undefined,
        run: async (options: { eachBatch: (payload: unknown) => Promise<void> }) => {
          eachBatch = options.eachBatch;
          fake.running = true;
          if (ends === "no statistics") return;
          const partition = {
            hi_offset: ends.high,
            lo_offset: 0,
            committed_offset: ends.committed,
          };
          config.stats_cb({
            message: JSON.stringify({ topics: { t: { partitions: { 0: partition } } } }),
          });
        },
        assignment: () => [{ topic: "t", partition: 0 }],
        commitOffsets: async () => undefined,
        pause: () => undefined,
        seek: () => undefined,
        resume: () => undefined,
        disconnect: async () => {
          fake.disconnected = true;
        },
      };
    },
    producer: () => ({ connect: async () => undefined, disconnect: async () => undefined }),
  } as unknown as Confluent.Kafka;
  return { kafka, consumers };
}

function queueOf(fake: { kafka: Confluent.Kafka }, over: { stallMs?: number } = {}) {
  return createKafkaQueue(
    { kind: "confluent", kafka: fake.kafka },
    {
      topics: async () => ["t"],
      groupId: "g",
      deadLetterTopic: "t-dead",
      topicsRefreshMs: 60_000,
      ...over,
    },
  );
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean | undefined, withinMs = 5_000) {
  const deadline = Date.now() + withinMs;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "timed out");
    await wait(20);
  }
}
