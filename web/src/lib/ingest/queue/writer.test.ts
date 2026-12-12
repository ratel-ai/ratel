import assert from "node:assert/strict";
import { after, test } from "node:test";
import { gzipSync } from "node:zlib";
import { loadFixture } from "@/lib/ledger/turns/real-fixtures";
import { handleLogsRequest } from "../otlp/logs-route-handler";
import { handleTracesRequest } from "../otlp/route-handler";
import { handleRuntimeEventsRequest } from "../trace-events/route-handler";
import type { IngestQueueAcceptDeps } from "./accept";
import { decodeEnvelope, type Envelope, encodeEnvelope } from "./envelope";
import { enqueueIngestBatch } from "./queries";
import {
  type Deployment,
  drain,
  drainLane,
  dumpTables,
  envelopeHandler,
  eventsBody,
  eventsRouteDeps,
  type IngestBody,
  ingestEvents,
  ingestLogs,
  ingestRequest,
  ingestThroughLane,
  ingestThroughWriter,
  ingestTraces,
  logsBody,
  logsRouteDeps,
  memoryStore,
  modelCallBody,
  ORGANIZATION_ID,
  PROJECT_ID,
  SECRET_KEY_ID,
  SHARED_KEY,
  SHARED_KEY_ID,
  setupDeployment,
  testQueue,
  tracesRouteDeps,
} from "./test-support";
import { type IngestWriterDeps, publishAccepted, UNAVAILABLE_MESSAGE } from "./writer";

/**
 * The Kafka writer of the three ingest routes (ADR-0010, `INGEST_KAFKA_WRITE`) over an in-memory topic: what the
 * routes publish, what they answer, and that the worker stores what a direct send stores. The real broker
 * is in `kafka/writer.integration.test.ts`.
 */

const TRACES: IngestBody[] = [
  ...["vercel-ai", "pydantic-ai"].flatMap((name) => loadFixture(name)),
  modelCallBody(),
];
const gzipped = (body: IngestBody): IngestBody => ({
  ...body,
  bytes: new Uint8Array(gzipSync(body.bytes)),
  contentEncoding: "gzip",
});
const SENT = {
  traces: [...TRACES, gzipped(modelCallBody("1763632801000000000"))],
  logs: [logsBody(), gzipped(logsBody(SHARED_KEY))],
};

const open: Deployment[] = [];
async function deployment(): Promise<Deployment> {
  const opened = await setupDeployment();
  open.push(opened);
  return opened;
}
after(async () => {
  for (const { client } of open) await client.close();
});

/** A writer onto an in-memory topic; `published` holds the records as the driver got them. */
function memoryWriter(fail?: () => Error) {
  const store = memoryStore();
  const queue = testQueue(store);
  const published: Envelope[] = [];
  const writer: IngestWriterDeps = {
    enabled: () => true,
    async publish(envelope) {
      if (fail) throw fail();
      // As the driver does: the frame is what goes on the topic.
      published.push(decodeEnvelope(encodeEnvelope(envelope)));
      await queue.publish(envelope);
    },
    organizationIdOf: async () => ORGANIZATION_ID,
  };
  return { store, queue, published, writer };
}

async function rowsStored(deployment: Deployment): Promise<number> {
  const tables = await dumpTables(deployment);
  return Object.entries(tables)
    .filter(
      // install_defaults holds what a migration decides once for the install, not what ingest stores.
      ([name]) =>
        !["organizations", "projects", "api_keys", "test_event_usage", "install_defaults"].includes(
          name,
        ),
    )
    .reduce((n, [, rows]) => n + rows.length, 0);
}

async function batchesQueued({ client }: Deployment): Promise<number> {
  const { rows } = await client.query<{ n: number }>(
    "select count(*)::int as n from ingest_batches",
  );
  return rows[0].n;
}

/** Rows as a direct send leaves them; a record without a time takes the time of its store. */
async function tablesOf(deployment: Deployment) {
  const { test_event_usage: _usage, ...dump } = await dumpTables(deployment);
  dump.otel_logs = dump.otel_logs.map((row) =>
    row.includes('"ratel.note"') ? row.replace(/"occurred_at":"[^"]+"/, "") : row,
  );
  return dump;
}

for (const lane of [false, true]) {
  const flag = `EXPERIMENTAL_INGEST_QUEUE ${lane ? "on" : "off"}`;

  test(`writer on: every export is one envelope as received, keyed by its project, with ${flag}`, async () => {
    const target = await deployment();
    const { published, writer } = memoryWriter();
    const answers = await ingestThroughWriter(target, SENT, writer, lane);

    assert.deepEqual(
      answers.map(({ status }) => status),
      answers.map(() => 202),
    );
    for (const answer of answers) {
      const protobuf = answer.headers.get("content-type") === "application/x-protobuf";
      assert.equal(answer.body, protobuf ? "" : "{}");
      assert.equal(
        [...answer.headers.keys()].some((name) => name.startsWith("x-ratel")),
        false,
      );
    }
    const sent = [
      ...SENT.traces.map((b) => ["traces", b] as const),
      ...SENT.logs.map((b) => ["logs", b] as const),
    ];
    assert.equal(published.length, sent.length);
    sent.forEach(([signal, body], i) => {
      const envelope = published[i];
      const shared = body.key === SHARED_KEY;
      assert.equal(envelope.signal, signal);
      assert.equal(envelope.projectId, PROJECT_ID);
      assert.equal(envelope.organizationId, ORGANIZATION_ID);
      assert.equal(envelope.keyId, shared ? SHARED_KEY_ID : SECRET_KEY_ID);
      assert.deepEqual(envelope.keyPolicy, { appendOnlyIngest: shared, sharedKeyLimits: shared });
      assert.equal(envelope.contentType, body.contentType);
      assert.equal(envelope.contentEncoding, body.contentEncoding ?? "identity");
      assert.deepEqual(Buffer.from(envelope.body), Buffer.from(body.bytes), "the body as received");
    });
    assert.equal(await rowsStored(target), 0, "the route stores nothing");
    assert.equal(await batchesQueued(target), 0, "ADR-0009's lane gets nothing");
  });

  test(`writer on: the worker stores what a direct send stores, with ${flag}`, async () => {
    const direct = await deployment();
    await ingestTraces(direct, SENT.traces);
    await ingestLogs(direct, SENT.logs);

    const target = await deployment();
    const { queue, published, writer } = memoryWriter();
    await ingestThroughWriter(target, SENT, writer, lane);
    await drain(queue, envelopeHandler(target), published.length);
    assert.deepEqual(await tablesOf(target), await tablesOf(direct));
    assert.ok((await tablesOf(direct)).otel_spans.length > 10);
  });

  test(`writer on, Kafka unreachable: 503 with Retry-After: 5, nothing stored, with ${flag}`, async () => {
    const target = await deployment();
    const { writer } = memoryWriter(() => new Error("broker down"));
    const answers = await ingestThroughWriter(target, SENT, writer, lane);
    for (const answer of answers) {
      assert.equal(answer.status, 503);
      assert.deepEqual(JSON.parse(answer.body), { error: UNAVAILABLE_MESSAGE });
      assert.equal(answer.headers.get("retry-after"), "5");
    }
    assert.equal(await rowsStored(target), 0);
    assert.equal(await batchesQueued(target), 0);
  });
}

// docs/self-hosting/ingest-queue.md: with both switches set the writer wins, and the worker still
// drains what the Postgres queue held from before. So a switch from one queue to the other loses nothing.
test("both switches: new requests go to Kafka, the lane still drains the batches it held, and nothing is lost", async () => {
  const direct = await deployment();
  await ingestTraces(direct, SENT.traces);
  await ingestLogs(direct, SENT.logs);

  const target = await deployment();
  // EXPERIMENTAL_INGEST_QUEUE on, writer off: the traces wait in ingest_batches.
  await ingestThroughLane(target, { traces: SENT.traces, logs: [], events: [] });
  const held = await batchesQueued(target);
  assert.ok(held > 0, "the lane holds batches");

  // Then INGEST_KAFKA_WRITE on as well: the writer takes the new requests, the lane gets none.
  const { queue, published, writer } = memoryWriter();
  const answers = await ingestThroughWriter(target, { traces: [], logs: SENT.logs }, writer, true);
  assert.deepEqual(
    answers.map(({ status }) => status),
    SENT.logs.map(() => 202),
  );
  assert.equal(published.length, SENT.logs.length);
  assert.equal(await batchesQueued(target), held, "the writer wins: no new batch");

  assert.equal((await drainLane(target)).done, held, "the worker drains what the lane held");
  await drain(queue, envelopeHandler(target), published.length);
  assert.deepEqual(await tablesOf(target), await tablesOf(direct));
});

/** ADR-0009's lane as `EXPERIMENTAL_INGEST_QUEUE` wires it into the routes: on or off. */
function laneOf(target: Deployment, lane: boolean): IngestQueueAcceptDeps {
  return {
    enabled: () => lane,
    enqueue: (batch) => enqueueIngestBatch(batch, target.db),
    scheduleDrain: () => undefined,
  };
}

for (const lane of [false, true]) {
  const flag = `EXPERIMENTAL_INGEST_QUEUE ${lane ? "on" : "off"}`;

  test(`a secret key's bad gzip is published as received and answered 202: the worker dead-letters it, with ${flag}`, async () => {
    const target = await deployment();
    const { store, queue, published, writer } = memoryWriter();
    const bad: IngestBody = {
      ...modelCallBody(),
      bytes: new Uint8Array([1, 2, 3]),
      contentEncoding: "gzip",
    };
    const answers = await ingestThroughWriter(target, { traces: [bad], logs: [] }, writer, lane);
    assert.equal(answers[0].status, 202);
    assert.deepEqual(Buffer.from(published[0].body), Buffer.from([1, 2, 3]));
    assert.equal(await batchesQueued(target), 0);
    await drain(queue, envelopeHandler(target), 1);
    assert.equal(store.deadLetters.length, 1);
    assert.equal(await rowsStored(target), 0);
  });

  test(`a shared key's bad gzip is refused at accept, as today, and nothing is published, with ${flag}`, async () => {
    const target = await deployment();
    const { published, writer } = memoryWriter();
    const bad: IngestBody = {
      ...modelCallBody(),
      key: SHARED_KEY,
      bytes: new Uint8Array([1, 2, 3]),
      contentEncoding: "gzip",
    };
    const [answer] = await ingestThroughWriter(target, { traces: [bad], logs: [] }, writer, lane);
    assert.equal(answer.status, 400);
    assert.equal(published.length, 0);
    assert.equal(await batchesQueued(target), 0);
  });

  test(`an unknown Content-Encoding is 415 for every key, and nothing is published, with ${flag}`, async () => {
    const target = await deployment();
    const { published, writer } = memoryWriter();
    const odd: IngestBody = { ...modelCallBody(), contentEncoding: "br" };
    const answers = await ingestThroughWriter(
      target,
      { traces: [odd, { ...odd, key: SHARED_KEY }], logs: [] },
      writer,
      lane,
    );
    assert.deepEqual(
      answers.map(({ status }) => status),
      [415, 415],
    );
    assert.equal(published.length, 0);
    assert.equal(await batchesQueued(target), 0);
  });

  test(`a shared key's item budget is charged before the publish; over it, nothing is published, with ${flag}`, async () => {
    const target = await deployment();
    const events: string[] = [];
    const { writer } = memoryWriter();
    const publish = writer.publish;
    writer.publish = async (envelope) => {
      events.push("publish");
      await publish(envelope);
    };
    let allowed = true;
    const publishableLimits = {
      check: () => ({ allowed: true }) as never,
      chargeItems: (_req: Request, _key: unknown, items: number) => {
        events.push(`charge ${items}`);
        return (allowed ? { allowed: true } : { allowed: false, retryAfterSeconds: 7 }) as never;
      },
    };
    const send = (body: IngestBody) =>
      handleLogsRequest(
        ingestRequest("logs", body),
        logsRouteDeps(target, {
          ingestWriter: writer,
          ingestQueue: laneOf(target, lane),
          publishableLimits,
        }),
      );
    assert.equal((await send(logsBody(SHARED_KEY))).status, 202);
    assert.equal((await send(logsBody())).status, 202, "a secret key is not charged");
    assert.deepEqual(events, ["charge 4", "publish", "publish"]);
    assert.equal(await rowsStored(target), 0, "nothing is stored inline");
    assert.equal(await batchesQueued(target), 0);

    allowed = false;
    events.length = 0;
    assert.equal((await send(logsBody(SHARED_KEY))).status, 429);
    assert.deepEqual(events, ["charge 4"]);
    assert.equal(await rowsStored(target), 0);
    assert.equal(await batchesQueued(target), 0);
  });

  test(`the trace quota refuses before the publish, with ${flag}`, async () => {
    const target = await deployment();
    const { published, writer } = memoryWriter();
    const response = await handleTracesRequest(
      ingestRequest("traces", modelCallBody()),
      tracesRouteDeps(target, {
        ingestWriter: writer,
        ingestQueue: laneOf(target, lane),
        checkEventQuota: async () => ({ ok: false, message: "over" }) as never,
      }),
    );
    assert.equal(response.status, 429);
    assert.equal(published.length, 0);
    assert.equal(await batchesQueued(target), 0);
  });

  test(`without an organization row the project's organization is published, never refused, with ${flag}`, async () => {
    const target = await deployment();
    const { published, writer } = memoryWriter();
    writer.organizationIdOf = async (projectId) => {
      assert.equal(projectId, PROJECT_ID);
      return ORGANIZATION_ID;
    };
    const response = await handleTracesRequest(
      ingestRequest("traces", modelCallBody()),
      tracesRouteDeps(target, {
        ingestWriter: writer,
        ingestQueue: laneOf(target, lane),
        getOrganizationByProjectId: async () => null,
      }),
    );
    assert.equal(response.status, 202);
    assert.equal(published[0].organizationId, ORGANIZATION_ID);
    assert.equal(await batchesQueued(target), 0);
  });

  test(`writer off: the routes answer as before and publish nothing, with ${flag}`, async () => {
    const target = await deployment();
    const { published, writer } = memoryWriter();
    writer.enabled = () => false;
    const response = await handleTracesRequest(
      ingestRequest("traces", modelCallBody()),
      tracesRouteDeps(target, { ingestWriter: writer, ingestQueue: laneOf(target, lane) }),
    );
    assert.equal(response.status, 202);
    const answer = JSON.parse(await response.text());
    assert.equal(published.length, 0);
    if (lane) {
      // ADR-0009's answer: the lane keeps the body, a worker stores it.
      assert.deepEqual(answer, { queued: 1 });
      assert.equal(await batchesQueued(target), 1);
      assert.equal(await rowsStored(target), 0);
    } else {
      assert.ok(answer.spans >= 1);
      assert.ok((await rowsStored(target)) > 0);
      assert.equal(await batchesQueued(target), 0);
    }
  });
}

// A pure function test: no route runs, so ADR-0009's lane has no meaning here and there is no lane loop.
test("publishAccepted: a publish that does not confirm in time is a failure, logged once", async () => {
  const errors: string[] = [];
  const ok = await publishAccepted(
    {
      projectId: PROJECT_ID,
      organizationId: ORGANIZATION_ID,
      keyId: SECRET_KEY_ID,
      keyPolicy: { appendOnlyIngest: false, sharedKeyLimits: false },
      signal: "traces",
      contentType: "application/json",
      contentEncoding: "x-gzip",
      body: new Uint8Array([1]),
    },
    {
      enabled: () => true,
      publish: () => new Promise(() => undefined),
      organizationIdOf: async () => ORGANIZATION_ID,
      timeoutMs: 20,
    },
    { logError: (message) => errors.push(message), captureFailure: () => errors.push("captured") },
  );
  assert.equal(ok, false);
  assert.deepEqual(errors, ["ingest publish failed", "captured"]);
});

const AT = Date.now() - 60_000;
const EVENTS = { traces: [], logs: [], events: [eventsBody(AT), eventsBody(AT + 1, SHARED_KEY)] };

for (const lane of [false, true]) {
  const flag = `EXPERIMENTAL_INGEST_QUEUE ${lane ? "on" : "off"}`;

  test(`events, writer on: one envelope per batch, the gateway's answer, stored with its rejects by the worker, with ${flag}`, async () => {
    const direct = await deployment();
    await ingestEvents(direct, EVENTS.events);
    const expected = await tablesOf(direct);
    assert.ok(expected.trace_event_rejects.length > 0, "the sample holds rejects");

    const target = await deployment();
    const { queue, published, writer } = memoryWriter();
    const answers = await ingestThroughWriter(target, EVENTS, writer, lane);
    EVENTS.events.forEach((body, i) => {
      const { events } = JSON.parse(new TextDecoder().decode(body.bytes)) as { events: unknown[] };
      assert.equal(answers[i].status, 202);
      assert.equal(answers[i].headers.get("content-type"), "application/json");
      assert.deepEqual(JSON.parse(answers[i].body), {
        accepted: events.length,
        duplicates: 0,
        rejected: [],
      });
      assert.equal(published[i].signal, "events");
      assert.equal(published[i].contentType, "application/json");
      assert.equal(published[i].contentEncoding, "identity");
      assert.equal(published[i].projectId, PROJECT_ID);
      assert.deepEqual(Buffer.from(published[i].body), Buffer.from(body.bytes));
    });
    assert.equal(await rowsStored(target), 0, "the route stores nothing");
    assert.equal(await batchesQueued(target), 0, "ADR-0009's lane gets nothing");

    await drain(queue, envelopeHandler(target), published.length);
    assert.deepEqual(await tablesOf(target), expected);
  });

  test(`events, writer on, Kafka unreachable: 503 with Retry-After: 5, nothing stored, with ${flag}`, async () => {
    const target = await deployment();
    const { writer } = memoryWriter(() => new Error("broker down"));
    for (const answer of await ingestThroughWriter(target, EVENTS, writer, lane)) {
      assert.equal(answer.status, 503);
      assert.equal(answer.headers.get("retry-after"), "5");
      assert.deepEqual(JSON.parse(answer.body), { error: UNAVAILABLE_MESSAGE });
    }
    assert.equal(await rowsStored(target), 0);
    assert.equal(await batchesQueued(target), 0);
  });
}

for (const lane of [false, true]) {
  const flag = `EXPERIMENTAL_INGEST_QUEUE ${lane ? "on" : "off"}`;

  test(`events, writer on: accept still refuses a bad shape, too many events, and an exhausted secret key, with ${flag}`, async () => {
    const target = await deployment();
    const { published, writer } = memoryWriter();
    const send = (bytes: string, over = {}) =>
      handleRuntimeEventsRequest(
        ingestRequest("events", {
          contentType: "application/json",
          bytes: new TextEncoder().encode(bytes),
        }),
        eventsRouteDeps(target, {
          ingestWriter: writer,
          ingestQueue: laneOf(target, lane),
          ...over,
        }),
      );
    assert.equal((await send("{")).status, 400);
    assert.equal((await send('{"events": 1}')).status, 400);
    const many = JSON.stringify({ events: Array.from({ length: 5_001 }, () => ({})) });
    assert.equal((await send(many)).status, 413);
    const spent = {
      rateLimiter: { consume: () => ({ allowed: false, retryAfterSeconds: 3 }) } as never,
    };
    assert.equal((await send('{"events": []}', spent)).status, 429);
    assert.equal(published.length, 0);
    assert.equal(await batchesQueued(target), 0);
  });

  test(`events, writer off: the route answers as before and publishes nothing, with ${flag}`, async () => {
    const target = await deployment();
    const { published, writer } = memoryWriter();
    writer.enabled = () => false;
    const body = eventsBody(AT);
    const response = await handleRuntimeEventsRequest(
      ingestRequest("events", body),
      eventsRouteDeps(target, { ingestWriter: writer, ingestQueue: laneOf(target, lane) }),
    );
    assert.equal(response.status, 202);
    const answer = (await response.json()) as {
      accepted: number;
      rejected: unknown[];
      queued?: number;
    };
    assert.equal(published.length, 0);
    if (lane) {
      const { events } = JSON.parse(new TextDecoder().decode(body.bytes)) as { events: unknown[] };
      // ADR-0009's answer: nothing is stored yet.
      assert.deepEqual(answer, { accepted: 0, duplicates: 0, rejected: [], queued: events.length });
      assert.equal(await batchesQueued(target), 1);
      assert.equal(await rowsStored(target), 0);
    } else {
      assert.ok(answer.accepted > 0 && answer.rejected.length > 0, "today's answer");
      assert.equal(await batchesQueued(target), 0);
    }
  });
}
