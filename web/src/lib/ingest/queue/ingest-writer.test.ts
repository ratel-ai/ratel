import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, test } from "node:test";
import { resetConfigForTests } from "@/config";
import { composition } from "@/lib/composition/ports";
import type { CompositionPorts } from "@/lib/contracts/composition";
import { handleLogsRequest } from "../otlp/logs-route-handler";
import { handleTracesRequest } from "../otlp/route-handler";
import { handleRuntimeEventsRequest } from "../trace-events/route-handler";
import type { IngestQueueAcceptDeps } from "./accept";
import { ingestWriterRouteDeps, resetIngestWriterForTests } from "./ingest-writer";
import { enqueueIngestBatch } from "./queries";
import { ingestQueueEnabled } from "./settings";
import {
  type Deployment,
  dumpTables,
  eventsBody,
  eventsRouteDeps,
  ingestRequest,
  logsBody,
  logsRouteDeps,
  modelCallBody,
  setupDeployment,
  tracesRouteDeps,
} from "./test-support";
import { UNAVAILABLE_MESSAGE } from "./writer";

/**
 * The routes as they are wired (`ingestWriterRouteDeps`, read per request): the switch alone turns the
 * writer on, and with it off no Kafka module loads, whatever `INGEST_QUEUE` says (ADR-0010).
 */

const { cache } = createRequire(import.meta.url);
const loaded = (name: string) =>
  Object.keys(cache).some((file) => file.includes(`/node_modules/${name}/`));

async function configure(env: Record<string, string>): Promise<void> {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("INGEST_") || key === "EXPERIMENTAL_INGEST_QUEUE") delete process.env[key];
  }
  Object.assign(process.env, env);
  resetConfigForTests();
  await resetIngestWriterForTests();
}

const deployments: Deployment[] = [];
async function deployment(): Promise<Deployment> {
  const opened = await setupDeployment();
  deployments.push(opened);
  return opened;
}

afterEach(() => configure({}));
after(async () => {
  for (const { client } of deployments) await client.close();
});

/**
 * ADR-0009's lane as the routes wire it (`ingestQueueAcceptDeps`): `EXPERIMENTAL_INGEST_QUEUE`, read per
 * request, over this test's database instead of the app's.
 */
function laneOf(target: Deployment): IngestQueueAcceptDeps {
  return {
    enabled: () => ingestQueueEnabled(),
    enqueue: (batch) => enqueueIngestBatch(batch, target.db),
    scheduleDrain: () => undefined,
  };
}

/** One request per signal, one after another. */
async function send(target: Deployment) {
  const answers: Response[] = [];
  for (const request of requests(target)) answers.push(await request());
  return answers;
}

function requests(target: Deployment): (() => Promise<Response>)[] {
  const ingestWriter = ingestWriterRouteDeps();
  const ingestQueue = laneOf(target);
  return [
    () =>
      handleTracesRequest(
        ingestRequest("traces", modelCallBody()),
        tracesRouteDeps(target, { ingestWriter, ingestQueue }),
      ),
    () =>
      handleLogsRequest(
        ingestRequest("logs", logsBody()),
        logsRouteDeps(target, { ingestWriter, ingestQueue }),
      ),
    () =>
      handleRuntimeEventsRequest(
        ingestRequest("events", eventsBody(Date.now() - 60_000)),
        eventsRouteDeps(target, { ingestWriter, ingestQueue }),
      ),
  ];
}

async function batchesQueued({ client }: Deployment): Promise<number> {
  const { rows } = await client.query<{ n: number }>(
    "select count(*)::int as n from ingest_batches",
  );
  return rows[0].n;
}

const stored = async (target: Deployment) => {
  const { otel_spans, otel_logs, trace_events } = await dumpTables(target);
  return otel_spans.length + otel_logs.length + trace_events.length;
};

// Order matters: what a process has loaded stays loaded.
const WRITER_OFF: Record<string, string>[] = [
  {},
  { INGEST_QUEUE: "kafka", INGEST_KAFKA_BROKERS: "127.0.0.1:1" },
];
for (const env of WRITER_OFF) {
  for (const lane of ["0", "1"]) {
    test(`writer off with ${JSON.stringify(env)} and EXPERIMENTAL_INGEST_QUEUE=${lane}: the routes answer as before and no Kafka module loads`, async () => {
      await configure({ ...env, EXPERIMENTAL_INGEST_QUEUE: lane });
      const target = await deployment();
      const answers = await send(target);
      for (const answer of answers) {
        assert.equal(answer.status, 202);
        assert.notDeepEqual(await answer.json(), {}, "today's answer, not the gateway's");
      }
      if (lane === "1") {
        // ADR-0009's lane keeps each body; a worker stores it.
        assert.equal(await batchesQueued(target), 3);
        assert.equal(await stored(target), 0);
      } else {
        assert.equal(await batchesQueued(target), 0);
        assert.ok((await stored(target)) > 0);
      }
      assert.equal(loaded("@confluentinc/kafka-javascript"), false);
    });
  }
}

for (const lane of ["0", "1"]) {
  test(`writer on, the edition's ingestTopicFor rejects: 503, nothing stored, with EXPERIMENTAL_INGEST_QUEUE=${lane}`, async () => {
    await configure({
      INGEST_KAFKA_WRITE: "1",
      INGEST_KAFKA_BROKERS: "127.0.0.1:1",
      INGEST_KAFKA_WRITE_TOPIC: "ingest",
      EXPERIMENTAL_INGEST_QUEUE: lane,
    });
    const ports = composition as { ingestTopicFor?: CompositionPorts["ingestTopicFor"] };
    const saved = ports.ingestTopicFor;
    ports.ingestTopicFor = async () => {
      throw new Error("edition down");
    };
    try {
      const target = await deployment();
      for (const answer of await send(target)) {
        assert.equal(answer.status, 503);
        assert.equal(answer.headers.get("retry-after"), "5");
        assert.deepEqual(await answer.json(), { error: UNAVAILABLE_MESSAGE });
      }
      assert.equal(await stored(target), 0);
      assert.equal(await batchesQueued(target), 0, "no fallback to ADR-0009's lane");
    } finally {
      ports.ingestTopicFor = saved;
    }
  });

  test(`writer on, Kafka unreachable: 503 with Retry-After: 5, nothing stored, with EXPERIMENTAL_INGEST_QUEUE=${lane}`, async () => {
    await configure({
      INGEST_KAFKA_WRITE: "1",
      INGEST_KAFKA_BROKERS: "127.0.0.1:1",
      INGEST_KAFKA_WRITE_TOPIC: "ingest",
      INGEST_QUEUE: "kafka",
      EXPERIMENTAL_INGEST_QUEUE: lane,
    });
    const target = await deployment();
    // At once: each waits for the 9 s in which the client may connect.
    for (const answer of await Promise.all(requests(target).map((request) => request()))) {
      assert.equal(answer.status, 503);
      assert.equal(answer.headers.get("retry-after"), "5");
      assert.deepEqual(await answer.json(), { error: UNAVAILABLE_MESSAGE });
    }
    assert.equal(await stored(target), 0);
    assert.equal(await batchesQueued(target), 0, "no fallback to ADR-0009's lane");
    assert.equal(loaded("@confluentinc/kafka-javascript"), true, "the switch loads the driver");
  });
}
