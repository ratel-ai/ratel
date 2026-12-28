import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { SettledDelivery } from "@/lib/contracts/ingest-queue";
import { loadPriceOverrides } from "@/lib/ingest/model-pricing/store";
import { handleLogsRequest, type LogsHandlerDeps } from "@/lib/ingest/otlp/logs-route-handler";
import { type ProcessLogsDeps, processLogs } from "@/lib/ingest/otlp/process-logs";
import type { ProcessTracesDeps } from "@/lib/ingest/otlp/process-traces";
import { processTraces } from "@/lib/ingest/otlp/process-traces";
import {
  findStoredOtelSpans,
  findTracesWithModelCalls,
  insertEventsWithMetrics,
  insertOtelLogs,
  insertOtelSpans,
} from "@/lib/ingest/otlp/queries";
import { handleTracesRequest, type TracesHandlerDeps } from "@/lib/ingest/otlp/route-handler";
import { settleRunSessions } from "@/lib/ingest/otlp/run-sessions";
import { findRuntimeInvokes } from "@/lib/ingest/otlp/runtime-facts-query";
import { createGenAiLogStore } from "@/lib/ingest/otlp/semconv/gen-ai-log-store";
import { createOtlpRawStore } from "@/lib/ingest/otlp-raw/store";
import type { IngestQueueAcceptDeps } from "@/lib/ingest/queue/accept";
import { drainIngestBatches, type IngestQueueStore } from "@/lib/ingest/queue/drain";
import { ENVELOPE_VERSION, type Envelope } from "@/lib/ingest/queue/envelope";
import type { KafkaClient } from "@/lib/ingest/queue/kafka/client";
import { type IngestPersistDeps, persistIngestBatch } from "@/lib/ingest/queue/persist";
import type { EnvelopeHandler, EnvelopeQueue } from "@/lib/ingest/queue/port/envelope-queue";
import type { RetryPolicy } from "@/lib/ingest/queue/port/settle";
import {
  createMemoryQueue,
  MemoryQueueStore,
} from "@/lib/ingest/queue/port/test-support/memory-queue";
import { createEnvelopeHandler } from "@/lib/ingest/queue/process";
import {
  claimNextIngestBatch,
  enqueueIngestBatch,
  failIngestBatch,
  markIngestBatchDone,
  retryIngestBatch,
} from "@/lib/ingest/queue/queries";
import type { IngestWriterDeps } from "@/lib/ingest/queue/writer";
import { type ProcessEventsDeps, processEvents } from "@/lib/ingest/trace-events/process-events";
import { insertTraceEventRejects, insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import {
  handleRuntimeEventsRequest,
  type RuntimeEventsHandlerDeps,
} from "@/lib/ingest/trace-events/route-handler";
import { enqueueBuildTraceTurnsJob } from "@/lib/ledger/turns/queries";
import { resolveProjectFromBearer } from "@/lib/platform/api-key-bearer";
import { chTablesWith, chTestRows, clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import type { getDb } from "@/lib/platform/db/client";
import * as tables from "@/lib/platform/db/tables";
import { USAGE_TABLE } from "@/lib/platform/db/test-migrations";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { touchApiKeyAt } from "@/lib/platform/projects/queries";
import { apiKeys } from "@/lib/platform/projects/schema";
import { createTokenBucketRateLimiter } from "@/lib/platform/rate-limit";
import { enqueueClusterIntentsJob } from "@/lib/readings/intent-engine/jobs";
import {
  enqueueFoldIntentGraphJob,
  type IntentGraphDb,
  syncIntentGraphLiveFromStatus,
} from "@/lib/readings/intent-graph/queries";

/** A deployment over PGlite whose routes store, and one that stores envelopes (ADR-0010). */

export const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
export const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
export const SECRET_KEY_ID = "33333333-3333-4333-8333-333333333333";
export const SHARED_KEY_ID = "44444444-4444-4444-8444-444444444444";
export const SECRET_KEY = "rtl_secret";
/** A publishable key: append only, with shared limits. */
export const SHARED_KEY = "rtl_shared";

export type Db = ReturnType<typeof getDb>;

const ORGANIZATION = { id: ORGANIZATION_ID, name: "Acme", slug: "acme" };
export const FAST_POLICY: RetryPolicy = {
  waitsMs: [5, 5, 5, 5],
  outageWaitMs: { first: 5, max: 20 },
};

/** An organization with one project and its two keys, over a migrated database. */
export const SEED_SQL = `
    insert into ${USAGE_TABLE} values (0);
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
    values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent');
    insert into api_keys (id, project_id, key_hash, key_prefix, scopes) values
      ('${SECRET_KEY_ID}', '${PROJECT_ID}', 'hashed:${SECRET_KEY}', 'rtl_s', '{*}'),
      ('${SHARED_KEY_ID}', '${PROJECT_ID}', 'hashed:${SHARED_KEY}', 'rtl_p',
       '{ingest:traces,ingest:logs,ingest:events}');
  `;

export interface Deployment {
  client: PGlite;
  db: Db;
  logs: { message: string; fields?: Record<string, unknown> }[];
}

export async function setupDeployment(open = createMigratedPGlite): Promise<Deployment> {
  const client = await open();
  await client.exec(SEED_SQL);
  await takeTraceStore(client);
  return deploymentOver(client);
}

/**
 * The trace data is stored in ClickHouse, one database for the test process (ADR-0025), and every
 * deployment stores the same project. So a new deployment takes the store: the trace rows of the
 * one before are kept in memory for its dumps, and the tables are emptied. A test that compares
 * two deployments sets them up and runs them one after the other.
 */
const TRACE_TABLES = {
  otel_spans: "spans",
  otel_logs: "logs",
  otel_trace_summaries: "traces",
  trace_scores: "scores",
  trace_events: "trace_events",
  trace_event_hits: "trace_event_hits",
} as const;
type TraceRows = Record<string, Record<string, unknown>[]>;

let storeHolder: PGlite | undefined;
const heldRows = new WeakMap<PGlite, TraceRows>();

async function takeTraceStore(client: PGlite): Promise<void> {
  if (storeHolder && storeHolder !== client) heldRows.set(storeHolder, await readTraceRows());
  await clearTraceTables();
  storeHolder = client;
}

/** The rows of the trace tables in ClickHouse, under the names of their Postgres tables. */
async function readTraceRows(): Promise<TraceRows> {
  const out: TraceRows = {};
  for (const [name, table] of Object.entries(TRACE_TABLES))
    out[name] = await chTestRows(`SELECT * FROM ${table} FINAL`);
  return out;
}

/** The trace rows of a deployment: ClickHouse's while it holds the store, else those it left. */
async function traceRowsOf(client: PGlite): Promise<TraceRows> {
  return storeHolder === client ? readTraceRows() : (heldRows.get(client) ?? {});
}

/** Gives the ClickHouse store to this deployment (as a new one takes it), with empty trace tables. */
export async function holdTraceStore({ client }: Deployment): Promise<void> {
  await takeTraceStore(client);
}

/**
 * The tables of the deployment with a row that holds the text anywhere: its Postgres tables, and
 * the ClickHouse tables while it holds the store, under their Postgres names (`spans` is
 * `otel_spans`).
 */
export async function tablesWith({ client }: Deployment, text: string): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    "select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
  );
  const found: string[] = [];
  for (const { name } of rows) {
    const { rows: hits } = await client.query<{ n: number }>(
      `select count(*)::int as n from "${name}" t where strpos(t::text, $1) > 0`,
      [text],
    );
    if (hits[0].n > 0) found.push(name);
  }
  if (storeHolder === client) {
    const postgresName = new Map<string, string>(
      Object.entries(TRACE_TABLES).map(([name, table]) => [table, name]),
    );
    for (const table of await chTablesWith(text)) found.push(postgresName.get(table) ?? table);
  }
  return found.sort();
}

/** How many rows a table of the deployment has: a trace table's are in ClickHouse. */
export async function countRows(deployment: Deployment, table: string): Promise<number> {
  if (table in TRACE_TABLES) {
    const rows = await traceRowsOf(deployment.client);
    return rows[table]?.length ?? 0;
  }
  const { rows } = await deployment.client.query<{ n: number }>(
    `select count(*)::int as n from "${table}"`,
  );
  return rows[0].n;
}

/** Another process of the deployment, over the same database or a connection of it that can end. */
export function deploymentOver(client: PGlite): Deployment {
  return { client, db: drizzle(client, { schema: tables }) as unknown as Db, logs: [] };
}

/** What the edition's monthly counter holds. */
export async function usageOf({ client }: Deployment): Promise<number> {
  const { rows } = await client.query<{ n: number }>(`select n from ${USAGE_TABLE}`);
  return rows[0].n;
}

const silent = { logWarn: () => undefined, shouldSampleSuccess: () => false };

/** What a trace store needs, the same for a request and an envelope. */
function storeDeps({ client, db }: Deployment) {
  return {
    insertEventsWithMetrics: (projectId, rows) => insertEventsWithMetrics(projectId, rows, db),
    insertTraceEvents: (projectId, events, _db, options) =>
      insertTraceEvents(projectId, events, db, options),
    insertOtelSpans: (projectId, rows, _db, options) =>
      insertOtelSpans(projectId, rows, db, options),
    findStoredOtelSpans: (projectId, spans) => findStoredOtelSpans(projectId, spans, db),
    incrementEventUsage: async (_organizationId, n) => {
      await client.query(`update ${USAGE_TABLE} set n = n + $1`, [n]);
    },
    findRuntimeInvokes: (projectId, probe) => findRuntimeInvokes(projectId, probe, db),
    settleRunSessions: (projectId, request) => settleRunSessions(projectId, request, db),
    agentSpanDedupe: {
      findTracesWithModelCalls: (projectId, traceIds) =>
        findTracesWithModelCalls(projectId, traceIds, db),
    },
    genAiLogs: createGenAiLogStore(() => db),
    modelPricing: { loadOverrides: (projectId) => loadPriceOverrides(projectId, db) },
    otlpRawCapture: { store: createOtlpRawStore({ db, dailyCapBytes: 1_000_000_000 }) },
    ingestLog: { sink: { info: () => undefined }, lookupLabels: async () => null },
    ...scheduleDeps(db),
  } satisfies Partial<ProcessTracesDeps>;
}

function scheduleDeps(db: Db) {
  return {
    traceTurns: {
      enqueueBuild: (projectId: string) => enqueueBuildTraceTurnsJob(projectId, db),
      scheduleProjectDrain: () => undefined,
    },
    enqueueFoldIntentGraphJob: (
      projectId: string,
      _payload: undefined,
      options: { minIntervalMs: number },
    ) => enqueueFoldIntentGraphJob(projectId, db, options),
    enqueueClusterIntentsJob: (
      projectId: string,
      _payload: undefined,
      options: { minIntervalMs: number },
    ) => enqueueClusterIntentsJob(projectId, db, options),
    scheduleProjectDrain: () => undefined,
  };
}

function authDeps({ db }: Deployment) {
  return {
    isDbConfigured: () => true,
    hashApiKey: (plaintext: string) => `hashed:${plaintext}`,
    findActiveApiKeyByHash: async (hash: string) => {
      const [row] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, hash));
      return row ?? null;
    },
    touchApiKey: async (id: string) => {
      await touchApiKeyAt(id, new Date(), db);
    },
    getOrganizationByProjectId: async () => ORGANIZATION as never,
    shouldSampleRejection: () => false,
    ...silent,
  };
}

export function tracesRouteDeps(
  deployment: Deployment,
  over: Partial<TracesHandlerDeps> = {},
): TracesHandlerDeps {
  return {
    scope: "ingest:traces",
    ...authDeps(deployment),
    ...storeDeps(deployment),
    checkEventQuota: async () => ({ ok: true }),
    ...over,
  };
}

export interface ProcessOverrides {
  traces?: Partial<ProcessTracesDeps>;
  logs?: Partial<ProcessLogsDeps>;
  events?: Partial<ProcessEventsDeps>;
}

export function processTracesDeps(
  deployment: Deployment,
  over: Partial<ProcessTracesDeps> = {},
): ProcessTracesDeps {
  return { ...storeDeps(deployment), ...observeDeps(deployment), ...over };
}

function observeDeps({ db, logs }: Deployment) {
  return {
    ...silent,
    logWarn: (message, fields) => logs.push({ message, fields }),
    logError: (message, _error, fields) => logs.push({ message, fields }),
    reportServerException: (() => undefined) as never,
    touchApiKeyAt: (id, at) => touchApiKeyAt(id, at, db),
  } satisfies Partial<ProcessTracesDeps>;
}

function logsStoreDeps({ db }: Deployment) {
  return {
    insertOtelLogs: (projectId, rows, _db, options) => insertOtelLogs(projectId, rows, db, options),
    genAiLogJoin: {
      store: createGenAiLogStore(() => db),
      modelPricing: { loadOverrides: (projectId: string) => loadPriceOverrides(projectId, db) },
    },
    otlpRawCapture: { store: createOtlpRawStore({ db, dailyCapBytes: 1_000_000_000 }) },
    ingestLog: { sink: { info: () => undefined }, lookupLabels: async () => null },
  } satisfies Partial<ProcessLogsDeps>;
}

export function logsRouteDeps(
  deployment: Deployment,
  over: Partial<LogsHandlerDeps> = {},
): LogsHandlerDeps {
  return { scope: "ingest:logs", ...authDeps(deployment), ...logsStoreDeps(deployment), ...over };
}

export function processLogsDeps(
  deployment: Deployment,
  over: Partial<ProcessLogsDeps> = {},
): ProcessLogsDeps {
  return { ...logsStoreDeps(deployment), ...observeDeps(deployment), ...over };
}

function eventsStoreDeps({ db }: Deployment) {
  return {
    insertTraceEvents: (projectId, events, _db, options) =>
      insertTraceEvents(projectId, events, db, {
        ...options,
        syncIntentGraphLive: (id, tx) => syncIntentGraphLiveFromStatus(id, tx as IntentGraphDb),
      }),
    insertTraceEventRejects: (projectId, rejects) =>
      insertTraceEventRejects(projectId, rejects, db),
    ...scheduleDeps(db),
  } satisfies Partial<ProcessEventsDeps>;
}

export function eventsRouteDeps(
  deployment: Deployment,
  over: Partial<RuntimeEventsHandlerDeps> = {},
): RuntimeEventsHandlerDeps {
  const auth = authDeps(deployment);
  return {
    scope: "ingest:events",
    resolveProjectFromBearer: (request, scope) => resolveProjectFromBearer(request, scope, auth),
    getOrganizationByProjectId: auth.getOrganizationByProjectId,
    rateLimiter: createTokenBucketRateLimiter({ limitPerMinute: 1_000, burst: 1_000 }),
    ...eventsStoreDeps(deployment),
    ...over,
  };
}

export function processEventsDeps(
  deployment: Deployment,
  over: Partial<ProcessEventsDeps> = {},
): ProcessEventsDeps {
  const { logError, reportServerException, touchApiKeyAt: touch } = observeDeps(deployment);
  return {
    ...eventsStoreDeps(deployment),
    logError,
    reportServerException,
    touchApiKeyAt: touch,
    ...over,
  };
}

/** What ADR-0009's lane persists with, over this deployment. */
export function persistDeps(deployment: Deployment): IngestPersistDeps {
  return {
    getOrganizationByProjectId: async () => ORGANIZATION as never,
    traces: storeDeps(deployment),
    logs: logsStoreDeps(deployment),
    events: eventsStoreDeps(deployment),
    logError: () => undefined,
    logWarn: () => undefined,
    reportServerException: (() => undefined) as never,
  };
}

export function envelopeHandler(
  deployment: Deployment,
  over: ProcessOverrides = {},
): EnvelopeHandler {
  return createEnvelopeHandler({
    findProject: async (projectId) =>
      projectId === PROJECT_ID ? { organization: ORGANIZATION as never } : null,
    traces: (envelope, context) =>
      processTraces(envelope, context, processTracesDeps(deployment, over.traces)),
    logs: (envelope, context) =>
      processLogs(envelope, context, processLogsDeps(deployment, over.logs)),
    events: (envelope, context) =>
      processEvents(envelope, context, processEventsDeps(deployment, over.events)),
  });
}

/** What the queues of one test share, as a broker's topic. */
export const memoryStore = () => new MemoryQueueStore();

/** A queue over the store; dead letters are in `store.deadLetters`. */
export function testQueue(store: MemoryQueueStore = memoryStore()): EnvelopeQueue {
  return createMemoryQueue(store, FAST_POLICY);
}

/** Runs a consumer until `count` deliveries ended, and stops it. */
export async function drain(
  queue: EnvelopeQueue,
  handler: EnvelopeHandler,
  count: number,
): Promise<SettledDelivery[]> {
  const settled: SettledDelivery[] = [];
  const consumer = queue.consume(handler, { onSettled: (delivery) => settled.push(delivery) });
  const deadline = Date.now() + 20_000;
  while (settled.length < count) {
    assert.ok(Date.now() < deadline, `timed out after ${settled.length} of ${count} deliveries`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await consumer.stop();
  return settled;
}

export interface IngestBody {
  contentType: string;
  bytes: Uint8Array;
  contentEncoding?: string;
  key?: string;
}

export function ingestRequest(
  signal: "traces" | "logs" | "events",
  { contentType, bytes, contentEncoding, key = SECRET_KEY }: IngestBody,
): Request {
  return new Request(`http://localhost/api/v1/${signal}`, {
    method: "POST",
    headers: {
      "Content-Type": contentType,
      Authorization: `Bearer ${key}`,
      ...(contentEncoding ? { "Content-Encoding": contentEncoding } : {}),
    },
    body: Buffer.from(bytes),
  });
}

type Signal = Envelope["signal"];
type Publisher = Pick<EnvelopeQueue, "publish">;

/** What a test sends, of each signal. */
export interface Sent {
  traces: IngestBody[];
  logs: IngestBody[];
  events: IngestBody[];
}

/** The envelope that a gateway writes for a request it accepted. */
export function envelopeOf(
  signal: Signal,
  { contentType, bytes, contentEncoding, key = SECRET_KEY }: IngestBody,
  receivedAt = Date.now(),
): Envelope {
  const shared = key === SHARED_KEY;
  return {
    version: ENVELOPE_VERSION,
    id: randomUUID(),
    projectId: PROJECT_ID,
    organizationId: ORGANIZATION_ID,
    keyId: shared ? SHARED_KEY_ID : SECRET_KEY_ID,
    keyPolicy: { appendOnlyIngest: shared, sharedKeyLimits: shared },
    signal,
    contentType: contentType as Envelope["contentType"],
    contentEncoding: (contentEncoding?.replace(/^x-/, "") ??
      "identity") as Envelope["contentEncoding"],
    receivedAt,
    body: bytes,
  };
}

/** Sends the bodies to the route, which stores them; with a queue, publishes their envelopes. */
async function ingest(
  signal: Signal,
  bodies: readonly IngestBody[],
  send: (request: Request) => Promise<Response>,
  queue?: Publisher,
): Promise<void> {
  for (const body of bodies) {
    if (queue) {
      await queue.publish(envelopeOf(signal, body));
      continue;
    }
    const response = await send(ingestRequest(signal, body));
    assert.equal(response.status, 202, await response.text());
  }
}

export const ingestTraces = (
  deployment: Deployment,
  bodies: readonly IngestBody[],
  queue?: Publisher,
) =>
  ingest(
    "traces",
    bodies,
    (request) => handleTracesRequest(request, tracesRouteDeps(deployment)),
    queue,
  );

export const ingestLogs = (
  deployment: Deployment,
  bodies: readonly IngestBody[],
  queue?: Publisher,
) =>
  ingest("logs", bodies, (request) => handleLogsRequest(request, logsRouteDeps(deployment)), queue);

export const ingestEvents = (
  deployment: Deployment,
  bodies: readonly IngestBody[],
  queue?: Publisher,
) =>
  ingest(
    "events",
    bodies,
    (request) => handleRuntimeEventsRequest(request, eventsRouteDeps(deployment)),
    queue,
  );

/** ADR-0009's queue over this deployment, as `EXPERIMENTAL_INGEST_QUEUE=1` wires it. */
export function laneStore({ db }: Deployment): IngestQueueStore {
  return {
    claim: (options) => claimNextIngestBatch(db, options),
    done: (id, attempt, result) => markIngestBatchDone(id, attempt, result, db),
    fail: (id, attempt, error) => failIngestBatch(id, attempt, error, db),
    retry: (id, attempt, error, options) => retryIngestBatch(id, attempt, error, options, db),
  };
}

/** Sends everything to the routes with the queue on. A shared key's requests are stored inline. */
export async function ingestThroughLane(deployment: Deployment, sent: Sent): Promise<void> {
  const ingestQueue: IngestQueueAcceptDeps = {
    enabled: () => true,
    enqueue: (batch) => enqueueIngestBatch(batch, deployment.db),
    scheduleDrain: () => undefined,
  };
  const { traces, logs, events } = sent;
  await ingest("traces", traces, (request) =>
    handleTracesRequest(request, tracesRouteDeps(deployment, { ingestQueue })),
  );
  await ingest("logs", logs, (request) =>
    handleLogsRequest(request, logsRouteDeps(deployment, { ingestQueue })),
  );
  await ingest("events", events, (request) =>
    handleRuntimeEventsRequest(request, eventsRouteDeps(deployment, { ingestQueue })),
  );
}

/** The answers of the routes with the Kafka writer on (`INGEST_KAFKA_WRITE`), in the order sent. */
export interface WriterAnswer {
  signal: Signal;
  status: number;
  body: string;
  headers: Headers;
}

/**
 * Sends the bodies to the routes with the Kafka writer on, which publish them through
 * `ingestWriter`; absent `events` send none. With `lane`, ADR-0009's queue is on too, so it would take what the writer did not.
 */
export async function ingestThroughWriter(
  deployment: Deployment,
  sent: Pick<Sent, "traces" | "logs"> & Partial<Pick<Sent, "events">>,
  ingestWriter: IngestWriterDeps,
  lane = false,
): Promise<WriterAnswer[]> {
  const ingestQueue: IngestQueueAcceptDeps = {
    enabled: () => lane,
    enqueue: (batch) => enqueueIngestBatch(batch, deployment.db),
    scheduleDrain: () => undefined,
  };
  const answers: WriterAnswer[] = [];
  const answer = async (signal: WriterAnswer["signal"], response: Response) => {
    answers.push({
      signal,
      status: response.status,
      body: await response.text(),
      headers: response.headers,
    });
  };
  for (const body of sent.traces) {
    const request = ingestRequest("traces", body);
    await answer(
      "traces",
      await handleTracesRequest(
        request,
        tracesRouteDeps(deployment, { ingestQueue, ingestWriter }),
      ),
    );
  }
  for (const body of sent.logs) {
    const request = ingestRequest("logs", body);
    await answer(
      "logs",
      await handleLogsRequest(request, logsRouteDeps(deployment, { ingestQueue, ingestWriter })),
    );
  }
  for (const body of sent.events ?? []) {
    const request = ingestRequest("events", body);
    await answer(
      "events",
      await handleRuntimeEventsRequest(
        request,
        eventsRouteDeps(deployment, { ingestQueue, ingestWriter }),
      ),
    );
  }
  return answers;
}

/** One worker's lane until the queue is empty. */
export function drainLane(deployment: Deployment, maxAttempts = 5) {
  const silentLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
  return drainIngestBatches(
    laneStore(deployment),
    (batch) => persistIngestBatch(batch, persistDeps(deployment)),
    { perProject: 0, maxAttempts, max: 10_000, log: silentLog },
  );
}

/** Columns that differ between two runs of the same input: random ids, and the time of the store. */
const VOLATILE: Record<string, readonly string[]> = {
  "*": ["received_at", "created_at", "updated_at"],
  api_keys: ["last_used_at"],
  events: ["id"],
  event_metrics: ["id", "event_id"],
  jobs: ["id"],
  otlp_raw_exports: ["id"],
  runtime_catalog_entries: ["first_seen_at"],
  runtime_event_sources: ["first_seen_at", "last_seen_at"],
  trace_event_hits: ["id", "event_time", "version"],
  // The stamp of a write is the Postgres clock: one row per write that committed.
  trace_event_commits: ["write_stamp", "committed_at"],
  // ClickHouse's own: the version of a row, and the times taken from its receipt.
  otel_spans: ["version"],
  otel_logs: ["version"],
  otel_trace_summaries: ["version", "spans_max_received_at"],
  trace_scores: ["version"],
  trace_events: ["version", "event_time"],
};

/**
 * Every row of every table, sorted, without the volatile columns. A metrics row names its event.
 * The trace tables are read from ClickHouse ({@link takeTraceStore}).
 */
export async function dumpTables(
  { client }: Deployment,
  { keep = [] }: { keep?: readonly string[] } = {},
): Promise<Record<string, string[]>> {
  const { rows: names } = await client.query<{ name: string }>(
    `select table_name as name from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
  );
  const dump: Record<string, string[]> = {};
  const traceRows = await traceRowsOf(client);
  // The trace tables are in ClickHouse alone (Postgres has dropped them): under their old names.
  const all = [...new Set([...names.map(({ name }) => name), ...Object.keys(TRACE_TABLES)])];
  for (const name of all) {
    // The queue itself.
    if (name === "ingest_batches") continue;
    // The trace data: its rows are in ClickHouse.
    const rows: { row: Record<string, unknown> }[] =
      name in TRACE_TABLES
        ? (traceRows[name] ?? []).map((row) => ({ row: { ...row } }))
        : (
            await client.query<{ row: Record<string, unknown> }>(
              name === "event_metrics"
                ? `select to_jsonb(t) || jsonb_build_object('event', e.dedupe_hash) as row
           from event_metrics t join events e on e.id = t.event_id`
                : `select to_jsonb(t) as row from "${name}" t`,
            )
          ).rows;
    const volatile = [...VOLATILE["*"], ...(VOLATILE[name] ?? [])].filter(
      (column) => !keep.includes(`${name}.${column}`),
    );
    dump[name] = rows
      .map(({ row }) => {
        for (const column of volatile) delete row[column];
        return JSON.stringify(row, sortedKeys);
      })
      .sort();
  }
  return dump;
}

function sortedKeys(_key: string, value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
}

const TRACE_ID = "0123456789abcdef0123456789abcdef";
const SPAN_ID = "0123456789abcdef";
const START_NANO = "1763632800000000000"; // 2025-11-20T10:00:00Z

const json = (value: unknown): IngestBody => ({
  contentType: "application/json",
  bytes: new TextEncoder().encode(JSON.stringify(value)),
});

const attributes = (values: Record<string, string | boolean>) =>
  Object.entries(values).map(([key, value]) => ({
    key,
    value: typeof value === "boolean" ? { boolValue: value } : { stringValue: value },
  }));

/** One model call, whose content comes in {@link logsBody}. */
export function modelCallBody(startTimeUnixNano = START_NANO): IngestBody {
  const span = {
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    name: "chat",
    startTimeUnixNano,
    endTimeUnixNano: startTimeUnixNano,
    attributes: [
      ...attributes({ "gen_ai.operation.name": "chat", "gen_ai.request.model": "gpt-5.5" }),
      { key: "gen_ai.usage.input_tokens", value: { intValue: "10" } },
    ],
  };
  return json({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] });
}

/** The call's content, a catalog definition, a record without a time, and one that is not kept. */
export function logsBody(key = SECRET_KEY): IngestBody {
  const logRecords = [
    {
      timeUnixNano: START_NANO,
      eventName: "gen_ai.client.inference.operation.details",
      traceId: TRACE_ID,
      spanId: SPAN_ID,
      attributes: attributes({
        "gen_ai.operation.name": "chat",
        "gen_ai.input.messages":
          '[{"role":"user","parts":[{"type":"text","content":"Weather in Rome?"}]}]',
        "gen_ai.output.messages":
          '[{"role":"assistant","parts":[{"type":"text","content":"Sunny."}],"finish_reason":"stop"}]',
      }),
    },
    {
      timeUnixNano: START_NANO,
      eventName: "ratel.catalog.definition",
      attributes: [
        ...attributes({
          "ratel.catalog.kind": "tool",
          "ratel.catalog.id": "send_invoice",
          "ratel.catalog.name": "send_invoice",
          "ratel.catalog.description": "Sends an invoice",
          "ratel.catalog.input_schema": "true",
          "ratel.catalog.output_schema": "true",
          "ratel.catalog.searchable_description": "Sends an invoice",
          "ratel.catalog.searchable_description_overridden": false,
          "ratel.catalog.content_hash": "b".repeat(64),
        }),
        { key: "ratel.catalog.tags", value: { arrayValue: { values: [] } } },
      ],
    },
    { eventName: "ratel.note", attributes: attributes({ "ratel.event.id": "note-1" }) },
    { timeUnixNano: START_NANO, eventName: "app.log", body: { stringValue: "not kept" } },
  ];
  return { ...json({ resourceLogs: [{ scopeLogs: [{ logRecords }] }] }), key };
}

/** Runtime events of every kind that ingest treats on its own, and two that it rejects. */
export function eventsBody(at: number, key = SECRET_KEY): IngestBody {
  const base = { v: 2, ts: at, session_id: "session-1", source_id: "worker-a" };
  return {
    ...json({
      events: [
        {
          ...base,
          event_id: "search-1",
          type: "search",
          origin: "agent",
          query: "weather",
          top_k: 5,
          hits: [{ tool_id: "get_weather", score: 1 }],
          took_ms: 3,
        },
        {
          ...base,
          event_id: "start-1",
          type: "invoke_start",
          tool_id: "get_weather",
          invocation_id: "i-1",
          args_size_bytes: 10,
        },
        {
          ...base,
          event_id: "end-1",
          type: "invoke_end",
          tool_id: "get_weather",
          invocation_id: "i-1",
          took_ms: 12,
          result_size_bytes: 20,
        },
        {
          ...base,
          event_id: "status-1",
          type: "usage_ranking_status",
          status: "active",
          reason: "enabled",
          rev: 1,
        },
        { ...base, event_id: "exp-1", type: "experiment_drop", experiment_id: "e", reason: "late" },
        { ...base, event_id: "later-1", type: "sdk_added_later", extra: true },
        { ...base, event_id: "bad-1", type: "search" },
        { nonsense: true },
      ],
    }),
    key,
  };
}

/** What a killed process' statements throw. */
export class Killed extends Error {
  override name = "Killed";
}

/**
 * A connection whose process dies at its `at`-th statement: that one and every later one throw, and
 * an open transaction rolls back. A commit counts as a statement.
 */
export function killableClient(
  client: PGlite,
  at: number,
): { client: PGlite; dead: () => boolean; statements: () => number } {
  let statements = 0;
  let dead = false;
  const step = () => {
    if (!dead) statements += 1;
    dead ||= statements >= at;
    if (dead) throw new Killed("the process is gone");
  };
  const wrap = <Target extends object>(target: Target): Target =>
    new Proxy(target, {
      get(object, name) {
        const value = Reflect.get(object, name);
        if (typeof value !== "function") return value;
        if (name === "query" || name === "exec") {
          return async (...args: unknown[]) => {
            step();
            return value.apply(object, args);
          };
        }
        if (name === "transaction") {
          return async (run: (tx: object) => Promise<unknown>) => {
            step();
            return value.call(object, async (tx: object) => {
              const result = await run(wrap(tx));
              step();
              return result;
            });
          };
        }
        return value.bind(object);
      },
    });
  return { client: wrap(client), dead: () => dead, statements: () => statements };
}

/**
 * The client under test (`client`, for the queue and the writer), and a second one (`kafka`) for the
 * suites' own admin, producer and reader.
 */
export async function testKafkaClients(
  brokers: string[],
): Promise<{ client: KafkaClient; kafka: KafkaClient }> {
  // Loaded here, not at the top: a test that imports this file and checks that no Kafka module
  // loads (ingest-writer.test.ts) must not load one through it.
  const { createKafkaClient } = await import("@/lib/ingest/queue/kafka/client");
  const connection = { brokers, security: "plaintext" } as const;
  const kafka = await createKafkaClient(connection);
  coordinatorReady ??= waitForCoordinator(kafka);
  await coordinatorReady;
  return { client: await createKafkaClient(connection), kafka };
}

let coordinatorReady: Promise<void> | undefined;

/**
 * Waits until a consumer has joined a group. `fetchOffsets` and `describeGroups` of the client's admin
 * (1.11.1) end the process with a segmentation fault while a broker that just started still places its
 * group coordinator. A consumer waits for the coordinator without that fault.
 */
async function waitForCoordinator(kafka: KafkaClient): Promise<void> {
  const topic = `coordinator-${randomUUID()}`;
  const admin = kafka.admin();
  await admin.connect();
  await admin.createTopics({ topics: [{ topic, numPartitions: 1 }] });
  await admin.disconnect();
  const consumer = kafka.consumer({ kafkaJS: { groupId: topic, autoCommit: false } });
  await consumer.connect();
  try {
    await consumer.subscribe({ topics: [topic] });
    await consumer.run({ eachMessage: async () => undefined });
    const deadline = Date.now() + 60_000;
    while (consumer.assignment().length === 0) {
      assert.ok(Date.now() < deadline, "no group coordinator within 60 s");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } finally {
    await consumer.disconnect();
  }
}

/** One record of a topic, as `readKafkaRecords` gives it. */
export interface KafkaTestRecord {
  partition: number;
  offset: string;
  key: Buffer | null;
  value: Buffer | null;
  headers: Record<string, string>;
}

/**
 * The first `count` records of a topic, read from its start by a group of its own. Gives what it has
 * after `timeoutMs`.
 */
export async function readKafkaRecords(
  kafka: KafkaClient,
  topic: string,
  count: number,
  timeoutMs = 30_000,
): Promise<KafkaTestRecord[]> {
  const records: KafkaTestRecord[] = [];
  const consumer = kafka.consumer({
    kafkaJS: {
      groupId: `reader-${randomUUID()}`,
      fromBeginning: true,
      maxBytesPerPartition: 8_388_608,
    },
  });
  await consumer.connect();
  try {
    await consumer.subscribe({ topics: [topic] });
    await consumer.run({
      eachMessage: async ({ partition, message }) => {
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(message.headers ?? {})) {
          if (value !== undefined) headers[name] = String(Array.isArray(value) ? value[0] : value);
        }
        records.push({
          partition,
          offset: message.offset,
          key: message.key ?? null,
          value: message.value ?? null,
          headers,
        });
      },
    });
    const deadline = Date.now() + timeoutMs;
    while (records.length < count && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } finally {
    await consumer.disconnect();
  }
  return records.slice(0, count);
}

/**
 * The offsets a group has committed on a topic, summed over its partitions: 0 before its first
 * commit (the client's admin lists no partition then). A fetch that the client marks retriable, or
 * that times out, is tried again.
 */
export async function committedOffsets(
  admin: ReturnType<KafkaClient["admin"]>,
  groupId: string,
  topic: string,
): Promise<number> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const [offsets] = await admin.fetchOffsets({ groupId, topics: [topic] });
      return (offsets?.partitions ?? []).reduce(
        (sum, { offset }) => sum + Math.max(0, Number(offset)),
        0,
      );
    } catch (error) {
      const { retriable, message } = error as { retriable?: boolean; message?: string };
      if (attempt >= 40 || !(retriable || /Timed out/.test(message ?? ""))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}
