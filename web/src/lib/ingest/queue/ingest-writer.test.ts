import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, test } from "node:test";
import { resetConfigForTests } from "@/config";
import { composition } from "@/lib/composition/ports";
import type { CompositionPorts } from "@/lib/contracts/composition";
import { handleLogsRequest } from "../otlp/logs-route-handler";
import { handleTracesRequest } from "../otlp/route-handler";
import { handleRuntimeEventsRequest } from "../trace-events/route-handler";
import { ingestWriterRouteDeps, resetIngestWriterForTests } from "./ingest-writer";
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

async function send(target: Deployment) {
  const ingestWriter = ingestWriterRouteDeps();
  const traces = await handleTracesRequest(
    ingestRequest("traces", modelCallBody()),
    tracesRouteDeps(target, { ingestWriter }),
  );
  const logs = await handleLogsRequest(
    ingestRequest("logs", logsBody()),
    logsRouteDeps(target, { ingestWriter }),
  );
  const events = await handleRuntimeEventsRequest(
    ingestRequest("events", eventsBody(Date.now() - 60_000)),
    eventsRouteDeps(target, { ingestWriter }),
  );
  return [traces, logs, events];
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
      // Without the lane wired here, every export is stored in the request.
      assert.ok((await stored(target)) > 0);
      assert.equal(loaded("kafkajs"), false);
    });
  }
}

test("writer on, the edition's ingestTopicFor rejects: 503, nothing stored", async () => {
  await configure({
    INGEST_KAFKA_WRITE: "1",
    INGEST_KAFKA_BROKERS: "127.0.0.1:1",
    INGEST_KAFKA_WRITE_TOPIC: "ingest",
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
  } finally {
    ports.ingestTopicFor = saved;
  }
});

test("writer on, Kafka unreachable: 503 with Retry-After: 5, nothing stored", async () => {
  await configure({
    INGEST_KAFKA_WRITE: "1",
    INGEST_KAFKA_BROKERS: "127.0.0.1:1",
    INGEST_KAFKA_WRITE_TOPIC: "ingest",
    INGEST_QUEUE: "kafka",
  });
  const target = await deployment();
  for (const answer of await send(target)) {
    assert.equal(answer.status, 503);
    assert.equal(answer.headers.get("retry-after"), "5");
    assert.deepEqual(await answer.json(), { error: UNAVAILABLE_MESSAGE });
  }
  assert.equal(await stored(target), 0);
  assert.equal(loaded("kafkajs"), true, "the switch loads the driver");
});
