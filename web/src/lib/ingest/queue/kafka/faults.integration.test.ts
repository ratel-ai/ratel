import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Kafka } from "kafkajs";
import type { EnvelopeHandler } from "@/lib/ingest/queue/port/envelope-queue";
import { envelope } from "@/lib/ingest/queue/port/test-support/conformance";
import { testKafkaClientKind, testKafkaClients } from "../test-support";
import { createKafkaQueue } from "./kafka-queue";

/**
 * The faults of the local stall test (ADR-0031), kept as tests: a group that rebalances while a
 * partition is held, and an event loop blocked past the session timeout. Against a real broker:
 * `TEST_KAFKA_BROKERS`, with the client of `TEST_KAFKA_CLIENT`.
 */
const brokers = process.env.TEST_KAFKA_BROKERS?.split(",");
/** The session timeout of the new client in `kafka-queue.ts`. */
const SESSION_TIMEOUT_MS = 10_000;
/**
 * The broker's container, for the outage test: it pauses the broker. Not set in CI, whose broker is
 * a service container that a step cannot pause.
 */
const container = process.env.TEST_KAFKA_CONTAINER;
const OUTAGE_MS = 90_000;

if (!brokers) {
  test("kafka faults", { skip: "TEST_KAFKA_BROKERS is not set" }, () => undefined);
} else {
  test("kafka: a consumer that joins while a partition is held loses nothing and commits nothing early", async () => {
    const t = await topicOf(brokers);
    const queue = t.queue({ waitsMs: [20_000, 10, 10, 10], outageWaitMs: { first: 10, max: 20 } });
    const project = randomUUID();
    const held = envelope(project);
    const behind = envelope(project);
    const acked: string[] = [];
    let heldDeliveries = 0;
    const handler: EnvelopeHandler = async ({ id }) => {
      if (id === held.id && ++heldDeliveries === 1) return { outcome: "retry", reason: "later" };
      acked.push(id);
      return { outcome: "ack" };
    };
    // What the group had committed each time it was read, and whether the held message was stored.
    const samples: { committed: number; heldStored: boolean }[] = [];
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        // The handler stores before the commit, so whether it stored is read after the commit:
        // read before, a store and commit during the read would look like an early commit.
        const committed = await t.committed();
        samples.push({ committed, heldStored: acked.includes(held.id) });
        await wait(100);
      }
    })();

    const first = queue.consume(handler);
    await queue.publish(held);
    await queue.publish(behind);
    await until(() => heldDeliveries === 1);
    // A second member of the group: the partitions are dealt again while one is held.
    const second = queue.consume(handler);
    await until(() => acked.includes(behind.id), 60_000);
    sampling = false;
    await sampler;

    assert.deepEqual(acked, [held.id, behind.id], "each once, in the project's order");
    assert.ok(
      samples.every(({ committed, heldStored }) => heldStored || committed === 0),
      "nothing is committed before the held message is stored",
    );
    await until(async () => (await t.committed()) === 2);
    assert.equal(await t.dead(), 0, "nothing is dead-lettered");
    await Promise.all([first.stop(), second.stop()]);
    await queue.close();
    await t.close();
  });

  test("kafka: the new client keeps its assignment while the event loop is blocked past the session timeout", {
    skip:
      testKafkaClientKind() !== "confluent" &&
      "KafkaJS sends heartbeats from the event loop: a block past the session timeout loses the group",
  }, async () => {
    const t = await topicOf(brokers);
    const queue = t.queue();
    const acked: string[] = [];
    const consumer = queue.consume(async ({ id }) => {
      acked.push(id);
      return { outcome: "ack" };
    });
    const before = envelope(randomUUID());
    await queue.publish(before);
    await until(() => acked.includes(before.id));
    const members = await t.members();
    assert.equal(members.length, 1);

    // librdkafka sends the heartbeats from its own thread.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SESSION_TIMEOUT_MS + 5_000);

    const after = envelope(randomUUID());
    await queue.publish(after);
    await until(() => acked.includes(after.id));
    assert.deepEqual(await t.members(), members, "the same member: no rejoin");
    assert.deepEqual(acked, [before.id, after.id], "nothing is delivered again");
    await consumer.stop();
    await queue.close();
    await t.close();
  });

  test("kafka: after a 90 s broker outage the new client stores new messages within 20 s", {
    skip:
      (!container && "TEST_KAFKA_CONTAINER is not set") ||
      (testKafkaClientKind() !== "confluent" && "the new client's session timeout"),
    timeout: OUTAGE_MS + 120_000,
  }, async () => {
    const t = await topicOf(brokers);
    const queue = t.queue();
    const acked: string[] = [];
    const handler: EnvelopeHandler = async ({ id }) => {
      acked.push(id);
      return { outcome: "ack" };
    };
    // Two members: after the outage the group must rebalance before it reads on.
    const first = queue.consume(handler);
    const second = queue.consume(handler);
    await until(async () => (await t.members()).length === 2, 60_000);
    const before = envelope(randomUUID());
    await queue.publish(before);
    await until(() => acked.includes(before.id));

    execFileSync("docker", ["pause", container as string]);
    try {
      await wait(OUTAGE_MS);
    } finally {
      execFileSync("docker", ["unpause", container as string]);
    }
    const back = Date.now();
    // Many projects, so that every partition and so both members get one.
    const after = Array.from({ length: 6 }, () => envelope(randomUUID()));
    for (const message of after) {
      // The producer may need a moment of its own to reconnect: that time counts too.
      await until(
        async () =>
          queue.publish(message).then(
            () => true,
            () => false,
          ),
        20_000,
      );
    }
    await until(() => after.every(({ id }) => acked.includes(id)), 60_000);
    const tookMs = Date.now() - back;
    console.log(`stored ${tookMs} ms after the broker came back`);
    assert.ok(tookMs < 20_000, `stored ${tookMs} ms after the broker came back`);
    await wait(2_000);
    for (const { id } of [before, ...after]) {
      assert.equal(acked.filter((seen) => seen === id).length, 1, "nothing lost, nothing twice");
    }
    await Promise.all([first.stop(), second.stop()]);
    await queue.close();
    await t.close();
  });
}

/** A topic of three partitions, its group, and the queue of the client under test over them. */
async function topicOf(servers: string[]) {
  const { client, kafka } = await testKafkaClients(servers);
  const admin = kafka.admin();
  await admin.connect();
  const topic = `faults-${randomUUID()}`;
  const groupId = `${topic}-group`;
  const deadLetterTopic = `${topic}-dead`;
  await admin.createTopics({
    waitForLeaders: true,
    topics: [
      { topic, numPartitions: 3 },
      { topic: deadLetterTopic, numPartitions: 1 },
    ],
  });
  return {
    queue: (policy?: Parameters<typeof createKafkaQueue>[1]["policy"]) =>
      createKafkaQueue(client, {
        topic,
        topics: async () => [topic],
        groupId,
        deadLetterTopic,
        ...(policy ? { policy } : {}),
      }),
    committed: () => committedOf(admin, groupId, topic),
    dead: async () => Number((await admin.fetchTopicOffsets(deadLetterTopic))[0].high),
    members: async () =>
      (await admin.describeGroups([groupId])).groups[0].members
        .map(({ memberId }) => memberId)
        .sort(),
    close: () => admin.disconnect(),
  };
}

async function committedOf(admin: ReturnType<Kafka["admin"]>, groupId: string, topic: string) {
  const [{ partitions }] = await admin.fetchOffsets({ groupId, topics: [topic] });
  return partitions.reduce((sum, { offset }) => sum + Math.max(0, Number(offset)), 0);
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean | Promise<boolean>, withinMs = 30_000) {
  const deadline = Date.now() + withinMs;
  while (!(await condition())) {
    assert.ok(Date.now() < deadline, "timed out");
    await wait(50);
  }
}
