import type { KafkaJS as Confluent } from "@confluentinc/kafka-javascript";
import {
  type Consumer,
  type EachBatchPayload,
  type Kafka,
  type PartitionAssigner,
  PartitionAssigners,
  Partitioners,
  type Producer,
} from "kafkajs";
import type { ConsumeOptions, IngestResult } from "@/lib/contracts/ingest-queue";
import { type Envelope, encodeEnvelope } from "@/lib/ingest/queue/envelope";
import type {
  EnvelopeConsumer,
  EnvelopeHandler,
  EnvelopeQueue,
} from "@/lib/ingest/queue/port/envelope-queue";
import {
  errorReason,
  RETRY_POLICY,
  type RetryPolicy,
  readFrame,
  runHandler,
  type Settlement,
  settle,
} from "@/lib/ingest/queue/port/settle";
import { getLogger } from "@/lib/platform/logger";
import { confluentLogger, type KafkaClient } from "./client";

const logger = getLogger("ingest:kafka");

/** A 4,000,000-byte body, its header and the record's own bytes (ADR-0010). */
const MAX_MESSAGE_BYTES = 4_200_000;
const HEARTBEAT_MS = 3_000;
/** KafkaJS heartbeats from the event loop, so a blocked loop must not end its session. */
const SESSION_TIMEOUT_MS = 45_000;
/**
 * librdkafka heartbeats on its own thread, so the new client's session can be short: after a broker
 * outage the group drops a member that is gone within 10 s, not 45 s (ADR-0031). A slow handler is
 * covered by `max.poll.interval.ms` (5 min), not by the session.
 */
const CONFLUENT_SESSION_TIMEOUT_MS = 10_000;
/** A consumer that holds partitions with records waiting and has stored nothing for this long. */
const STALL_MS = 120_000;
const RESTART_WAIT_MS = 5_000;
/** The broker's wait for every in-sync replica, per send. */
const SEND_TIMEOUT_MS = 8_000;
/** A publish answers within 10 s (ADR-0010): librdkafka gives a record up before that. */
const DELIVERY_TIMEOUT_MS = 9_000;

export interface KafkaQueueOptions {
  /** Where `publish` writes; absent, this process only consumes. */
  topic?: string;
  /**
   * The topics to consume, an explicit list. Read again every `topicsRefreshMs`, so that a topic
   * can be added or removed while the process runs.
   */
  topics: () => Promise<readonly string[]>;
  groupId: string;
  deadLetterTopic: string;
  policy?: RetryPolicy;
  /** Partitions that one consumer processes at the same time. */
  concurrency?: number;
  topicsRefreshMs?: number;
  /** How long a stalled consumer of the new client may make no progress (`STALL_MS`). */
  stallMs?: number;
}

export interface KafkaQueue extends EnvelopeQueue {
  /** Closes the producer. Consumers stop through their own handle. */
  close(): Promise<void>;
}

type Settings = Required<Omit<KafkaQueueOptions, "topic">> & Pick<KafkaQueueOptions, "topic">;

/** The managed service's queue (ADR-0010). Loaded only with `INGEST_QUEUE=kafka`. */
export function createKafkaQueue(client: KafkaClient, options: KafkaQueueOptions): KafkaQueue {
  const settings: Settings = {
    ...options,
    policy: options.policy ?? RETRY_POLICY,
    concurrency: options.concurrency ?? 4,
    topicsRefreshMs: options.topicsRefreshMs ?? 30_000,
    stallMs: options.stallMs ?? STALL_MS,
  };
  const producer = lazyProducer(client);
  return {
    async publish(envelope) {
      const frame = encodeEnvelope(envelope);
      const { topic } = settings;
      if (!topic) throw new Error("INGEST_KAFKA_TOPIC is not set");
      await producer.send(topic, { key: envelope.projectId, value: Buffer.from(frame) });
    },
    consume(handler, consumeOptions = {}) {
      return new KafkaConsumer(client, producer, settings, handler, consumeOptions);
    },
    close: () => producer.close(),
  };
}

/** Publishes envelopes to any topic, keyed by project: the writer of `INGEST_KAFKA_WRITE`. */
export interface KafkaWriter {
  /** Resolves after every in-sync replica has the record. */
  publish(topic: string, envelope: Envelope): Promise<void>;
  close(): Promise<void>;
}

export function createKafkaWriter(client: KafkaClient): KafkaWriter {
  const producer = lazyProducer(client);
  return {
    publish: (topic, envelope) =>
      producer.send(topic, {
        key: envelope.projectId,
        value: Buffer.from(encodeEnvelope(envelope)),
      }),
    close: () => producer.close(),
  };
}

/** One record, as both clients take it. */
interface OutgoingMessage {
  key: string | Buffer | null;
  value: Buffer;
  headers?: Record<string, string>;
}

interface LazyProducer {
  /** Resolves after every in-sync replica has the record. */
  send(topic: string, message: OutgoingMessage): Promise<void>;
  close(): Promise<void>;
}

/** The part of a connected producer that `lazyProducer` uses, on either client. */
interface ConnectedProducer {
  send(topic: string, message: OutgoingMessage): Promise<unknown>;
  disconnect(): Promise<void>;
}

/** Connects on the first send, and again after a connection that failed. */
function lazyProducer(client: KafkaClient): LazyProducer {
  let connected: Promise<ConnectedProducer> | undefined;
  const connect = () =>
    client.kind === "kafkajs" ? kafkajsProducer(client.kafka) : confluentProducer(client.kafka);
  return {
    async send(topic, message) {
      connected ??= connect();
      let producer: ConnectedProducer;
      try {
        producer = await connected;
      } catch (error) {
        connected = undefined;
        throw error;
      }
      await producer.send(topic, message);
    },
    async close() {
      const open = connected;
      connected = undefined;
      await (await open?.catch(() => undefined))?.disconnect();
    },
  };
}

async function kafkajsProducer(kafka: Kafka): Promise<ConnectedProducer> {
  const producer: Producer = kafka.producer({
    allowAutoTopicCreation: false,
    // The hash of the Java client, so that every writer of a topic puts a project in one partition.
    createPartitioner: Partitioners.DefaultPartitioner,
  });
  await producer.connect();
  return {
    send: (topic, message) =>
      producer.send({ topic, acks: -1, timeout: SEND_TIMEOUT_MS, messages: [message] }),
    disconnect: () => producer.disconnect(),
  };
}

/**
 * The new client takes acks and the timeout in its config, not per send. Its default partitioner,
 * `murmur2_random`, puts a key where KafkaJS's `DefaultPartitioner` and the gateway's franz-go do
 * (`partitioner.integration.test.ts`).
 */
async function confluentProducer(kafka: Confluent.Kafka): Promise<ConnectedProducer> {
  const producer = kafka.producer({
    kafkaJS: { acks: -1, timeout: SEND_TIMEOUT_MS, allowAutoTopicCreation: false },
    "message.timeout.ms": DELIVERY_TIMEOUT_MS,
    // librdkafka refuses a record over 1,000,000 bytes by default; an envelope can be 4,000,000.
    "message.max.bytes": MAX_MESSAGE_BYTES,
  });
  await withinDeadline(producer.connect(), DELIVERY_TIMEOUT_MS).catch((error) => {
    // Ends the attempt in flight; the publish does not wait for it.
    producer.disconnect().catch(() => undefined);
    throw error;
  });
  return {
    send: (topic, message) => producer.send({ topic, messages: [message] }),
    disconnect: () => producer.disconnect(),
  };
}

/**
 * The new client retries a connect up to 5 times of about 16 s each, and its knob is also the
 * retries of a send, which must stay: so the connect gets a deadline of its own.
 */
async function withinDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Kafka did not connect within ${ms} ms`)), ms);
  });
  work.catch(() => undefined);
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A message that failed and is the next one of its partition. */
interface FailedMessage {
  offset: string;
  attempts: number;
  outages: number;
  firstFailedAt: Date | null;
}

/** Reads the topic list, and keeps one Kafka consumer running on it. */
class KafkaConsumer implements EnvelopeConsumer {
  private stopping = false;
  private interrupt: (() => void) | undefined;
  private readonly finished: Promise<void>;

  constructor(
    private readonly client: KafkaClient,
    private readonly producer: LazyProducer,
    private readonly settings: Settings,
    private readonly handler: EnvelopeHandler,
    private readonly options: ConsumeOptions,
  ) {
    this.finished = this.run();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.interrupt?.();
    await this.finished;
  }

  private async run(): Promise<void> {
    let session: TopicsSession | undefined;
    let topics: readonly string[] = [];
    while (!this.stopping) {
      const listed = await this.listTopics();
      if (listed && (!sameTopics(listed, topics) || session?.failed)) {
        await session?.stop();
        session = undefined;
        topics = listed;
        if (topics.length > 0 && !this.stopping) session = await this.start(topics);
      }
      const failed = topics.length > 0 && (!session || session.failed);
      await this.pause(failed ? RESTART_WAIT_MS : this.settings.topicsRefreshMs, session);
      if (failed && !session) topics = [];
    }
    await session?.stop();
  }

  private async listTopics(): Promise<readonly string[] | null> {
    try {
      return [...new Set(await this.settings.topics())].sort();
    } catch (error) {
      logger.error({ reason: errorReason(error) }, "read ingest topics failed");
      return null;
    }
  }

  private async start(topics: readonly string[]): Promise<TopicsSession | undefined> {
    const session = new TopicsSession(
      this.client,
      this.producer,
      this.settings,
      this.handler,
      this.options,
    );
    try {
      await session.start(topics, () => this.interrupt?.());
      logger.info(
        { topics: topics.length, groupId: this.settings.groupId },
        "consume ingest topics",
      );
      return session;
    } catch (error) {
      logger.error({ reason: errorReason(error), topics }, "consume ingest topics failed");
      await session.stop().catch(() => undefined);
      return undefined;
    }
  }

  private async pause(ms: number, session: TopicsSession | undefined): Promise<void> {
    if (this.stopping || session?.failed) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.interrupt = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.interrupt = undefined;
  }
}

/** A message of a batch, as both clients give it. */
interface BatchMessage {
  key: Buffer | null;
  value: Buffer | null;
  offset: string;
}

/** The part of an `eachBatch` payload that a session uses, on either client. */
interface BatchPayload {
  batch: { topic: string; partition: number; messages: BatchMessage[] };
  heartbeat(): Promise<void>;
  isRunning(): boolean;
  isStale(): boolean;
  resolveOffset(offset: string): void;
}

type TopicPartitions = { topic: string; partitions: number[] }[];

/** One client's consumer, as a session drives it. */
interface SessionConsumer {
  /** Connects, subscribes from the start of each topic, and runs without auto-commit. */
  start(
    topics: readonly string[],
    eachBatch: (payload: BatchPayload) => Promise<void>,
  ): Promise<void>;
  /** KafkaJS sends heartbeats from the event loop, so a long handler must renew them. */
  readonly renewsHeartbeats: boolean;
  pause(partitions: TopicPartitions): void;
  seek(at: { topic: string; partition: number; offset: string }): void;
  resume(partitions: TopicPartitions): void;
  commit(at: { topic: string; partition: number; offset: string }): Promise<void>;
  disconnect(): Promise<void>;
  /**
   * Whether a partition of this consumer, other than the held ones (`topic:partition`), has records
   * past its committed offset. Absent: the client signals every failure itself (KafkaJS's CRASH).
   */
  waiting?(held: ReadonlySet<string>): Promise<boolean>;
}

/** What a session hears from its consumer. */
interface SessionEvents {
  /** The consumer cannot recover: the session needs a new one. */
  failed(): void;
  /** These partitions left this consumer in a rebalance. */
  revoked(partitions: { topic: string; partition: number }[]): void;
  stopping(): boolean;
}

function sessionConsumer(
  client: KafkaClient,
  settings: Settings,
  events: SessionEvents,
): SessionConsumer {
  return client.kind === "kafkajs"
    ? kafkajsConsumer(client.kafka, settings, events)
    : confluentConsumer(client.kafka, settings, events);
}

/**
 * KafkaJS's round robin under librdkafka's name for it. A group runs one protocol that every member
 * supports: KafkaJS names its assigner `RoundRobinAssigner` and the new client `roundrobin`, so the
 * broker refuses the second client with `Inconsistent group protocol` while the first one has a
 * member. A KafkaJS member that offers both joins a group of either (ADR-0031); both encode the
 * standard consumer protocol.
 */
const librdkafkaRoundRobin: PartitionAssigner = (config) => ({
  ...PartitionAssigners.roundRobin(config),
  name: "roundrobin",
});

function kafkajsConsumer(kafka: Kafka, settings: Settings, events: SessionEvents): SessionConsumer {
  const consumer: Consumer = kafka.consumer({
    groupId: settings.groupId,
    // The first protocol that every member offers wins: `roundrobin` once no older member is left.
    partitionAssigners: [librdkafkaRoundRobin, PartitionAssigners.roundRobin],
    allowAutoTopicCreation: false,
    sessionTimeout: SESSION_TIMEOUT_MS,
    heartbeatInterval: HEARTBEAT_MS,
    maxBytesPerPartition: MAX_MESSAGE_BYTES,
    maxWaitTimeInMs: 500,
    retry: { restartOnFailure: async () => !events.stopping() },
  });
  return {
    renewsHeartbeats: true,
    async start(topics, eachBatch) {
      consumer.on(consumer.events.CRASH, ({ payload }) => {
        if (!payload.restart) events.failed();
      });
      await consumer.connect();
      // Without a committed offset, from the start: a moved topic holds what nobody has read.
      await consumer.subscribe({ topics: [...topics], fromBeginning: true });
      await consumer.run({
        autoCommit: false,
        eachBatchAutoResolve: false,
        partitionsConsumedConcurrently: settings.concurrency,
        eachBatch: (payload: EachBatchPayload) => eachBatch(payload),
      });
    },
    pause: (partitions) => consumer.pause(partitions),
    seek: (at) => consumer.seek(at),
    resume: (partitions) => consumer.resume(partitions),
    commit: (at) => consumer.commitOffsets([at]),
    disconnect: () => consumer.disconnect(),
  };
}

const TOPIC_REFRESH_MS = 10_000;
/**
 * How often librdkafka reports its statistics, which the stall check reads: 30 s, or a quarter of
 * a shorter stall time (tests).
 */
const statsMs = (stallMs: number) => Math.min(30_000, Math.max(1_000, Math.floor(stallMs / 4)));

/** A partition's offsets as librdkafka last saw them: -1001 is "none". */
interface PartitionOffsets {
  high: number;
  low: number;
  committed: number;
}

/** Reads `hi_offset`, `lo_offset` and `committed_offset` of every partition from a statistics JSON. */
export function readPartitionOffsets(json: string, into: Map<string, PartitionOffsets>): void {
  const stats = JSON.parse(json) as {
    topics?: Record<
      string,
      {
        partitions?: Record<
          string,
          { hi_offset?: number; lo_offset?: number; committed_offset?: number }
        >;
      }
    >;
  };
  into.clear();
  for (const [topic, { partitions = {} } = {}] of Object.entries(stats.topics ?? {})) {
    for (const [id, offsets] of Object.entries(partitions)) {
      // -1 is librdkafka's internal "unassigned" partition.
      if (id === "-1") continue;
      into.set(`${topic}:${id}`, {
        high: offsets.hi_offset ?? -1,
        low: offsets.lo_offset ?? -1,
        committed: offsets.committed_offset ?? -1001,
      });
    }
  }
}

/** librdkafka's code of a revoke in `rebalance_cb` (`CODES.ERRORS.ERR__REVOKE_PARTITIONS`). */
const REVOKE_PARTITIONS = -174;
/**
 * What the client logs, without end, once its consumer has a fatal error (a fenced member):
 * librdkafka's text of `ERR__FATAL` (-150). The client passes its logger the text only, not the
 * error and its code, so the text is the signal; `fatal.test.ts` pins it to the code.
 */
export const FATAL = "Local: Fatal error";

/**
 * The new client (ADR-0031): heartbeats run on librdkafka's thread, `fromBeginning` and
 * `autoCommit` are config, and it has no `CRASH` event and always restarts by itself. A consumer
 * that cannot recover keeps logging a fatal error, so its own logger is the signal. A consumer
 * that stops without that line is caught by the session's stall check (`waiting`).
 */
function confluentConsumer(
  kafka: Confluent.Kafka,
  settings: Settings,
  events: SessionEvents,
): SessionConsumer {
  /** Each partition's offsets in librdkafka's last statistics (`statistics.interval.ms`). */
  const partitions = new Map<string, PartitionOffsets>();
  const logger = confluentLogger(({ level, message }) => {
    if (level === "error" && message.includes(FATAL)) events.failed();
  });
  const consumer = kafka.consumer({
    kafkaJS: {
      groupId: settings.groupId,
      allowAutoTopicCreation: false,
      sessionTimeout: CONFLUENT_SESSION_TIMEOUT_MS,
      heartbeatInterval: HEARTBEAT_MS,
      maxBytesPerPartition: MAX_MESSAGE_BYTES,
      maxWaitTimeInMs: 500,
      // Without a committed offset, from the start: a moved topic holds what nobody has read.
      fromBeginning: true,
      autoCommit: false,
      logger,
    },
    // librdkafka sees a subscribed topic that is created later at its next metadata refresh, every
    // 5 min by default; KafkaJS's session tries the list again every 5 s.
    "topic.metadata.refresh.interval.ms": TOPIC_REFRESH_MS,
    // The stall check reads each partition's offsets from these.
    "statistics.interval.ms": statsMs(settings.stallMs),
    stats_cb: (stats: { message: string }) => {
      try {
        readPartitionOffsets(stats.message, partitions);
      } catch (error) {
        logger.warn(`read Kafka client statistics failed: ${errorReason(error)}`);
      }
    },
    // The partitions go only after every batch in hand has ended (the client runs a revoke once
    // its workers stop), so a message in hand still commits; its hold ends here.
    rebalance_cb: (error: { code: number }, assignment: { topic: string; partition: number }[]) => {
      if (error.code === REVOKE_PARTITIONS) events.revoked(assignment);
    },
  });
  return {
    renewsHeartbeats: false,
    async start(topics, eachBatch) {
      await consumer.connect();
      await consumer.subscribe({ topics: [...topics] });
      await consumer.run({
        eachBatchAutoResolve: false,
        partitionsConsumedConcurrently: settings.concurrency,
        eachBatch: (payload) => eachBatch(payload),
      });
    },
    pause: (partitions) => consumer.pause(partitions),
    seek: (at) => consumer.seek(at),
    resume: (partitions) => consumer.resume(partitions),
    commit: (at) => consumer.commitOffsets([at]),
    disconnect: () => consumer.disconnect(),
    async waiting(held) {
      // From librdkafka's own statistics: no request to the broker, so no extra IAM login, and a
      // broker that does not answer leaves the last figures, which decide nothing new.
      return consumer.assignment().some(({ topic, partition }) => {
        if (held.has(`${topic}:${partition}`)) return false;
        const offsets = partitions.get(`${topic}:${partition}`);
        if (!offsets || offsets.high < 0) return false;
        // No commit yet: the group reads from the start of what the topic still holds.
        const next = offsets.committed < 0 ? Math.max(offsets.low, 0) : offsets.committed;
        return offsets.high > next;
      });
    },
  };
}

/** One Kafka consumer over a fixed list of topics. */
class TopicsSession {
  /** The client gave up: the consumer needs a new one. */
  failed = false;
  private stopping = false;
  private onFailed: () => void = () => undefined;
  private readonly consumer: SessionConsumer;
  private readonly inHand = new Set<Promise<void>>();
  /** The end of the hold of each held partition. */
  private readonly holds = new Map<string, NodeJS.Timeout>();
  /** The failed message of each partition, in memory only: a rebalance starts its count again. */
  private readonly failures = new Map<string, FailedMessage>();
  /** The last batch or commit of this consumer. */
  private progressAt = Date.now();
  private watchdog: NodeJS.Timeout | undefined;

  constructor(
    client: KafkaClient,
    private readonly producer: LazyProducer,
    private readonly settings: Settings,
    private readonly handler: EnvelopeHandler,
    private readonly options: ConsumeOptions,
  ) {
    this.consumer = sessionConsumer(client, settings, {
      failed: () => {
        if (this.failed || this.stopping) return;
        this.failed = true;
        this.onFailed();
      },
      revoked: (partitions) => {
        for (const { topic, partition } of partitions) this.releaseHold(topic, partition);
      },
      stopping: () => this.stopping,
    });
  }

  async start(topics: readonly string[], onFailed: () => void): Promise<void> {
    this.onFailed = onFailed;
    await this.consumer.start(topics, (batch) => {
      this.progressAt = Date.now();
      return this.track(this.consumeBatch(batch));
    });
    this.progressAt = Date.now();
    if (this.consumer.waiting) {
      const every = Math.max(1_000, Math.floor(this.settings.stallMs / 4));
      this.watchdog = setInterval(() => void this.checkStalled(), every);
      this.watchdog.unref();
    }
  }

  /**
   * A consumer that holds partitions with records waiting, has nothing in hand and has stored
   * nothing for `stallMs` has stopped without saying so: the session needs a new one. A check that
   * cannot reach the broker decides nothing (an outage is not a stall).
   */
  private async checkStalled(): Promise<void> {
    if (this.failed || this.stopping || this.inHand.size > 0) return;
    if (Date.now() - this.progressAt < this.settings.stallMs) return;
    let waiting: boolean;
    try {
      waiting = (await this.consumer.waiting?.(new Set(this.holds.keys()))) ?? false;
    } catch (error) {
      logger.warn({ reason: errorReason(error) }, "check ingest consumer progress failed");
      return;
    }
    if (!waiting || this.failed || this.stopping || this.inHand.size > 0) return;
    if (Date.now() - this.progressAt < this.settings.stallMs) return;
    logger.error(
      { groupId: this.settings.groupId, idleMs: Date.now() - this.progressAt },
      "ingest consumer stalled",
    );
    this.failed = true;
    this.onFailed();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    clearInterval(this.watchdog);
    for (const timer of this.holds.values()) clearTimeout(timer);
    this.holds.clear();
    // The message in hand and its commit, before the consumer leaves the group.
    await Promise.allSettled(this.inHand);
    await this.consumer.disconnect();
  }

  private track(work: Promise<void>): Promise<void> {
    this.inHand.add(work);
    return work.finally(() => this.inHand.delete(work));
  }

  private async consumeBatch(payload: BatchPayload): Promise<void> {
    const { batch, heartbeat, isRunning, isStale, resolveOffset } = payload;
    for (const message of batch.messages) {
      if (this.stopping || !isRunning() || isStale()) return;
      const settled = await this.deliver(payload, message);
      if (!settled) return;
      resolveOffset(message.offset);
      await heartbeat();
    }
  }

  /** False when the message stays the next one of its partition. */
  private async deliver(payload: BatchPayload, message: BatchMessage): Promise<boolean> {
    const { topic, partition } = payload.batch;
    const failure = this.failureOf(topic, partition, message.offset);
    const attempt = failure.attempts + 1;
    const renewal = this.consumer.renewsHeartbeats
      ? setInterval(() => {
          // A rebalance shows at the next heartbeat of the loop.
          payload.heartbeat().catch(() => undefined);
        }, HEARTBEAT_MS)
      : undefined;
    try {
      const frame = message.value ?? Buffer.alloc(0);
      const read = readFrame(frame);
      const result: IngestResult = read.ok
        ? await runHandler(this.handler, read.envelope, { attempt })
        : read.result;
      let settlement = settle(result, { attempt, outages: failure.outages }, this.settings.policy);
      if (settlement.action !== "ack" && result.outcome !== "outage") {
        failure.attempts = attempt;
        failure.firstFailedAt ??= new Date();
      }
      if (settlement.action === "dead-letter") {
        settlement = await this.deadLetter(message, frame, settlement, failure, topic, partition);
      }
      if (settlement.action === "redeliver") {
        if (settlement.outage) failure.outages += 1;
        else failure.outages = 0;
        this.holdPartition(topic, partition, message.offset, settlement.waitMs);
      } else {
        await this.commitPast(topic, partition, message.offset);
      }
      this.options.onSettled?.({
        messageId: read.ok ? read.envelope.id : null,
        projectId: message.key?.toString("utf8") ?? null,
        attempt,
        outcome: outcomeOf(settlement),
        reason: settlement.action === "ack" ? null : settlement.reason,
      });
      return settlement.action !== "redeliver";
    } finally {
      clearInterval(renewal);
    }
  }

  private failureOf(topic: string, partition: number, offset: string): FailedMessage {
    const key = `${topic}:${partition}`;
    const known = this.failures.get(key);
    if (known?.offset === offset) return known;
    const fresh = { offset, attempts: 0, outages: 0, firstFailedAt: null };
    this.failures.set(key, fresh);
    return fresh;
  }

  /** A dead letter that cannot be written is not lost: the message is delivered again. */
  private async deadLetter(
    message: BatchMessage,
    frame: Buffer,
    settlement: Extract<Settlement, { action: "dead-letter" }>,
    failure: FailedMessage,
    topic: string,
    partition: number,
  ): Promise<Settlement> {
    const now = new Date();
    try {
      await this.producer.send(this.settings.deadLetterTopic, {
        key: message.key,
        value: frame,
        headers: {
          reason: settlement.reason,
          deliveries: String(failure.attempts),
          first_failed_at: (failure.firstFailedAt ?? now).toISOString(),
          last_failed_at: now.toISOString(),
          source: `${topic}/${partition}/${message.offset}`,
        },
      });
      return settlement;
    } catch (error) {
      logger.error({ reason: errorReason(error) }, "write ingest dead letter failed");
      // The message has failed as often as it may: the next delivery ends here again.
      failure.attempts = Math.max(0, failure.attempts - 1);
      return settle(
        { outcome: "outage", reason: "the dead letter could not be written" },
        { attempt: failure.attempts, outages: failure.outages },
        this.settings.policy,
      );
    }
  }

  /** Waits without the partition's later messages, and then reads it from this message again. */
  private holdPartition(topic: string, partition: number, offset: string, waitMs: number): void {
    const partitions = [{ topic, partitions: [partition] }];
    this.consumer.pause(partitions);
    this.consumer.seek({ topic, partition, offset });
    this.endHold(topic, partition);
    const timer = setTimeout(() => {
      this.holds.delete(`${topic}:${partition}`);
      if (this.stopping) return;
      try {
        this.consumer.resume(partitions);
      } catch (error) {
        // Not connected any more: the next consumer reads the partition from its commit.
        logger.warn(
          { reason: errorReason(error), topic, partition },
          "resume ingest partition failed",
        );
      }
    }, waitMs);
    this.holds.set(`${topic}:${partition}`, timer);
  }

  /**
   * A held partition that leaves this consumer in a rebalance: its pause would outlive the hold if
   * the rebalance gives it back here, so it is resumed now. Whoever owns it next reads it from its
   * commit, which is the held message.
   */
  private releaseHold(topic: string, partition: number): void {
    if (!this.holds.has(`${topic}:${partition}`)) return;
    this.endHold(topic, partition);
    try {
      this.consumer.resume([{ topic, partitions: [partition] }]);
    } catch (error) {
      logger.warn(
        { reason: errorReason(error), topic, partition },
        "resume ingest partition failed",
      );
    }
  }

  private endHold(topic: string, partition: number): void {
    const key = `${topic}:${partition}`;
    clearTimeout(this.holds.get(key));
    this.holds.delete(key);
  }

  private async commitPast(topic: string, partition: number, offset: string): Promise<void> {
    await this.consumer.commit({
      topic,
      partition,
      offset: (BigInt(offset) + BigInt(1)).toString(),
    });
    this.progressAt = Date.now();
  }
}

function outcomeOf(settlement: Settlement): IngestResult["outcome"] {
  if (settlement.action !== "redeliver") return settlement.action;
  return settlement.outage ? "outage" : "retry";
}

function sameTopics(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((topic, index) => topic === b[index]);
}
