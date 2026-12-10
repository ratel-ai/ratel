import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resolveConfig } from "@/config";
import { handleLogsRequest } from "@/lib/ingest/otlp/logs-route-handler";
import { handleTracesRequest } from "@/lib/ingest/otlp/route-handler";
import { createPiiIngest, type PiiIngestDeps } from "@/lib/ingest/pii/ingest";
import { DEFAULT_PII_SETTINGS, type PiiSettings } from "@/lib/ingest/pii/settings";
import { loadPiiSettings, savePiiSettings } from "@/lib/ingest/pii/store";
import { type PiiDetector, PiiDetectorUnavailableError } from "@/lib/ingest/pii/types";
import { drainIngestBatches } from "@/lib/ingest/queue/drain";
import { decodeEnvelope, encodeEnvelope } from "@/lib/ingest/queue/envelope";
import { persistIngestBatch } from "@/lib/ingest/queue/persist";
import {
  type Deployment,
  dumpTables,
  envelopeHandler,
  envelopeOf,
  eventsRouteDeps,
  type IngestBody,
  ingestRequest,
  ingestThroughLane,
  laneStore,
  logsRouteDeps,
  PROJECT_ID,
  persistDeps,
  setupDeployment,
  tracesRouteDeps,
} from "@/lib/ingest/queue/test-support";
import { handleRuntimeEventsRequest } from "@/lib/ingest/trace-events/route-handler";
import { piiRedactionDecided } from "@/lib/platform/pii-redaction-flag";

/**
 * PII Redaction through the real ingest paths, over a real database (ADR-0024): what a customer
 * sends with personal data in it, and then every table searched for each value that was sent.
 */

const TRACE = "a1".repeat(16);
const START = "1763632800000000000"; // 2025-11-20T10:00:00Z

// Made up, and written in parts so that no scanner reads a leaked key.
const EMAIL = "ana.rios@example.com";
const CARD = "4111 1111 1111 1111";
const PHONE = "+34 612 345 678";
const FIRST_NAME = "Mateo";
const KEY = ["sk", "live", "Ex4mpleKeyN0tReal7Qw9Zr2Lp"].join("_");
const SENT = [EMAIL, CARD, PHONE, FIRST_NAME, KEY];

const ON: PiiSettings = { ...DEFAULT_PII_SETTINGS, enabled: true };

let deployment: Deployment;

before(async () => {
  deployment = await setupDeployment();
});

after(() => deployment.client.close());

/** The ingest step over a deployment's own database, read fresh each time. */
function redactionOf(target: Deployment, over: Partial<PiiIngestDeps> = {}) {
  return createPiiIngest({
    secret: () => "test-secret",
    settings: (projectId) => loadPiiSettings(projectId, target.db as never),
    available: async () => true,
    now: (() => {
      // A minute later at each read: no choice is kept between two tests.
      let at = 0;
      return () => {
        at += 61_000;
        return at;
      };
    })(),
    ...over,
  });
}

const json = (value: unknown): IngestBody => ({
  contentType: "application/json",
  bytes: new TextEncoder().encode(JSON.stringify(value)),
});

const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } });

/** A model call and a tool call, with personal data under canonical keys, vendor keys and events. */
function traceBody(trace = TRACE): IngestBody {
  const span = (id: string, more: object) => ({
    traceId: trace,
    spanId: id.repeat(8),
    startTimeUnixNano: START,
    endTimeUnixNano: START,
    kind: 3,
    ...more,
  });
  return json({
    resourceSpans: [
      {
        resource: { attributes: [attribute("service.name", "shop"), attribute("user.id", EMAIL)] },
        scopeSpans: [
          {
            spans: [
              span("b1", {
                name: "chat gpt-4o",
                attributes: [
                  attribute("gen_ai.operation.name", "chat"),
                  attribute("gen_ai.request.model", "gpt-4o"),
                  attribute("session.id", EMAIL),
                  attribute(
                    "gen_ai.input.messages",
                    JSON.stringify([
                      {
                        role: "user",
                        parts: [{ type: "text", content: `I am ${EMAIL}, my card is ${CARD}` }],
                      },
                    ]),
                  ),
                  attribute(
                    "gen_ai.output.messages",
                    JSON.stringify([
                      {
                        role: "assistant",
                        parts: [{ type: "text", content: `I will call you on ${PHONE}.` }],
                      },
                    ]),
                  ),
                  // What an older SDK sends: the canonical keys are copied from it.
                  attribute("ai.prompt", `Reach me at ${EMAIL}`),
                  { key: "gen_ai.usage.input_tokens", value: { intValue: "12" } },
                ],
                events: [
                  {
                    name: "gen_ai.user.message",
                    timeUnixNano: START,
                    attributes: [attribute("content", `Phone ${PHONE}`)],
                  },
                ],
              }),
              span("c1", {
                name: "execute_tool find_customer",
                parentSpanId: "b1".repeat(8),
                attributes: [
                  attribute("gen_ai.operation.name", "execute_tool"),
                  attribute("gen_ai.tool.name", "find_customer"),
                  attribute(
                    "gen_ai.tool.call.arguments",
                    JSON.stringify({ query: EMAIL, api_key: KEY }),
                  ),
                  // JSON in a string, in a string: what an MCP tool answers.
                  attribute(
                    "gen_ai.tool.call.result",
                    JSON.stringify({
                      content: [
                        {
                          type: "text",
                          text: JSON.stringify({ first_name: FIRST_NAME, email: EMAIL, orders: 3 }),
                        },
                      ],
                    }),
                  ),
                ],
              }),
            ],
          },
        ],
      },
    ],
  });
}

function logsBody(): IngestBody {
  return json({
    resourceLogs: [
      {
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: START,
                eventName: "gen_ai.client.inference.operation.details",
                traceId: TRACE,
                spanId: "d1".repeat(8),
                body: { stringValue: `The user ${EMAIL} asked for a refund` },
                attributes: [
                  attribute("gen_ai.operation.name", "chat"),
                  attribute(
                    "gen_ai.input.messages",
                    JSON.stringify([
                      { role: "user", parts: [{ type: "text", content: `Card ${CARD}` }] },
                    ]),
                  ),
                ],
              },
            ],
          },
        ],
      },
    ],
  });
}

function eventsBody(): IngestBody {
  return json({
    events: [
      {
        v: 2,
        ts: Date.now() - 60_000,
        session_id: "session-1",
        source_id: "worker-a",
        event_id: "search-pii-1",
        type: "search",
        origin: "agent",
        query: `refund for ${EMAIL}, phone ${PHONE}`,
        top_k: 5,
        hits: [{ tool_id: "find_customer", score: 1 }],
        took_ms: 3,
      },
    ],
  });
}

/** The tables with a row that holds the text anywhere. */
async function tablesWith({ client }: Deployment, text: string): Promise<string[]> {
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
  return found.sort();
}

async function assertNothingSentIsStored(target: Deployment): Promise<void> {
  for (const value of SENT) assert.deepEqual(await tablesWith(target, value), [], value);
}

async function count({ client }: Deployment, table: string): Promise<number> {
  const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from "${table}"`);
  return rows[0].n;
}

const sendTraces = (target: Deployment, redaction?: ReturnType<typeof redactionOf>) =>
  handleTracesRequest(
    ingestRequest("traces", traceBody()),
    tracesRouteDeps(target, redaction ? { redaction } : {}),
  );

test("a project's choice is stored, and its salt is made once", async () => {
  assert.equal(await loadPiiSettings(PROJECT_ID, deployment.db as never), null);
  await savePiiSettings(PROJECT_ID, { ...ON, enabled: false }, "user_1", deployment.db as never);
  const first = await loadPiiSettings(PROJECT_ID, deployment.db as never);
  assert.ok(first && /^[0-9a-f]{32}$/.test(first.salt));
  const choice: PiiSettings = {
    enabled: true,
    preset: "standard",
    overrides: { CITY: false },
    maskStyle: "label",
    rules: [{ kind: "terms", label: "PROJECT", values: ["Bluebird"] }],
  };
  await savePiiSettings(PROJECT_ID, choice, "user_2", deployment.db as never);
  assert.deepEqual(await loadPiiSettings(PROJECT_ID, deployment.db as never), {
    ...choice,
    salt: first.salt,
  });
  const { rows } = await deployment.client.query("select updated_by from pii_redaction_settings");
  assert.deepEqual(rows, [{ updated_by: "user_2" }]);
});

test("off: a project that did not turn redaction on is stored as before, with its raw body", async () => {
  await savePiiSettings(PROJECT_ID, { ...ON, enabled: false }, null, deployment.db as never);
  const plain = await setupDeployment();
  try {
    for (const [target, redaction] of [
      [deployment, redactionOf(deployment)],
      [plain, undefined],
    ] as const) {
      assert.equal((await sendTraces(target, redaction)).status, 202);
    }
    const ours = await dumpTables(deployment);
    const { pii_redaction_settings: _settings, ...rest } = ours;
    const { pii_redaction_settings: _none, ...theirs } = await dumpTables(plain);
    assert.deepEqual(rest, theirs);
    assert.equal(await count(deployment, "otlp_raw_exports"), 1);
    assert.ok((await tablesWith(deployment, EMAIL)).includes("otel_spans"));
  } finally {
    await plain.client.close();
  }
});

test("traces: nothing that was sent is in a table, and the raw body is not kept", async () => {
  const fresh = await setupDeployment();
  try {
    await savePiiSettings(PROJECT_ID, ON, null, fresh.db as never);
    assert.equal((await sendTraces(fresh, redactionOf(fresh))).status, 202);

    assert.ok((await count(fresh, "otel_spans")) >= 2);
    assert.ok((await count(fresh, "events")) >= 1);
    await assertNothingSentIsStored(fresh);
    assert.equal(await count(fresh, "otlp_raw_exports"), 0);
    // The search does find what is stored.
    for (const mask of ["[EMAIL]", "[CARD]", "[PHONE]", "[NAME]"]) {
      assert.ok((await tablesWith(fresh, mask)).length > 0, mask);
    }
    // A session that is an email is a token, the same on every row: sessions still group.
    const { rows } = await fresh.client.query<{ session_id: string; end_user_id: string }>(
      "select distinct session_id, end_user_id from otel_spans",
    );
    assert.equal(rows.length, 1);
    assert.match(rows[0].session_id, /^\[EMAIL_[0-9a-f]{16}\]$/);
    assert.equal(rows[0].end_user_id, rows[0].session_id);

    // Sent again: the same rows, and nothing new.
    const once = await dumpTables(fresh);
    assert.equal((await sendTraces(fresh, redactionOf(fresh))).status, 202);
    assert.deepEqual(await dumpTables(fresh), once);
  } finally {
    await fresh.client.close();
  }
});

test("logs and runtime events: nothing that was sent is in a table", async () => {
  const fresh = await setupDeployment();
  try {
    await savePiiSettings(PROJECT_ID, ON, null, fresh.db as never);
    const redaction = redactionOf(fresh);
    const logs = await handleLogsRequest(
      ingestRequest("logs", logsBody()),
      logsRouteDeps(fresh, { redaction }),
    );
    assert.equal(logs.status, 202, await logs.clone().text());
    const events = await handleRuntimeEventsRequest(
      ingestRequest("events", eventsBody()),
      eventsRouteDeps(fresh, { redaction }),
    );
    assert.equal(events.status, 202, await events.clone().text());

    assert.equal(await count(fresh, "otel_logs"), 1);
    assert.equal(await count(fresh, "trace_events"), 1);
    await assertNothingSentIsStored(fresh);
    assert.equal(await count(fresh, "otlp_raw_exports"), 0);
    assert.ok((await tablesWith(fresh, "[EMAIL]")).includes("otel_logs"));
    assert.ok((await tablesWith(fresh, "refund for [EMAIL], phone [PHONE]")).length > 0);
  } finally {
    await fresh.client.close();
  }
});

test("a project's own rules: its words, fields and patterns are masked, its never-mask values stay", async () => {
  const fresh = await setupDeployment();
  try {
    const choice: PiiSettings = {
      ...ON,
      rules: [
        { kind: "terms", label: "TICKET", values: ["refund"] },
        { kind: "fields", label: "ORDERS", values: ["orders"] },
        { kind: "allow", values: [PHONE] },
        { kind: "patterns", label: "TOOL_REF", values: ["find_cust[a-z]+"] },
      ],
    };
    await savePiiSettings(PROJECT_ID, choice, null, fresh.db as never);
    const redaction = redactionOf(fresh);
    assert.equal((await sendTraces(fresh, redaction)).status, 202);
    const logs = await handleLogsRequest(
      ingestRequest("logs", logsBody()),
      logsRouteDeps(fresh, { redaction }),
    );
    assert.equal(logs.status, 202, await logs.clone().text());
    const events = await handleRuntimeEventsRequest(
      ingestRequest("events", eventsBody()),
      eventsRouteDeps(fresh, { redaction }),
    );
    assert.equal(events.status, 202, await events.clone().text());

    // The built-in rules still apply.
    for (const value of [EMAIL, CARD, FIRST_NAME, KEY]) {
      assert.deepEqual(await tablesWith(fresh, value), [], value);
    }
    // A word of the project's: in the log body and in the search query. The rule itself is in
    // the settings table, and only there.
    const telemetryWith = async (text: string) =>
      (await tablesWith(fresh, text)).filter((table) => table !== "pii_redaction_settings");
    assert.deepEqual(await telemetryWith("refund"), []);
    assert.ok((await tablesWith(fresh, "asked for a [TICKET]")).includes("otel_logs"));
    assert.ok((await tablesWith(fresh, "[TICKET] for [EMAIL]")).includes("trace_events"));
    // A field of the project's, in JSON in a tool result.
    assert.ok((await tablesWith(fresh, "[ORDERS]")).includes("otel_spans"));
    // A pattern of the project's (RE2), in a span's name.
    assert.ok((await tablesWith(fresh, "execute_tool [TOOL_REF]")).includes("otel_spans"));
    // A value the project keeps readable, though the phone rule finds it.
    assert.ok((await telemetryWith(PHONE)).length > 0);
    assert.deepEqual(await tablesWith(fresh, "[PHONE]"), []);
  } finally {
    await fresh.client.close();
  }
});

test("the queue's consumer redacts too: an envelope processed twice is stored once", async () => {
  const fresh = await setupDeployment();
  try {
    await savePiiSettings(PROJECT_ID, ON, null, fresh.db as never);
    const redaction = redactionOf(fresh);
    const handler = envelopeHandler(fresh, {
      traces: { redaction },
      logs: { redaction },
      events: { redaction },
    });
    const envelopes = [
      envelopeOf("traces", traceBody()),
      envelopeOf("logs", logsBody()),
      envelopeOf("events", eventsBody()),
    ].map((envelope) => decodeEnvelope(encodeEnvelope(envelope)));
    for (const envelope of envelopes) {
      assert.deepEqual(await handler(envelope, { attempt: 1 }), { outcome: "ack" });
    }
    await assertNothingSentIsStored(fresh);
    assert.equal(await count(fresh, "otlp_raw_exports"), 0);
    const once = await dumpTables(fresh);
    for (const envelope of envelopes) {
      assert.deepEqual(await handler(envelope, { attempt: 2 }), { outcome: "ack" });
    }
    assert.deepEqual(await dumpTables(fresh), once);
  } finally {
    await fresh.client.close();
  }
});

test("the Postgres queue: a worker redacts what it stores, and a stored batch keeps no bytes", async () => {
  const fresh = await setupDeployment();
  try {
    await savePiiSettings(PROJECT_ID, ON, null, fresh.db as never);
    const redaction = redactionOf(fresh);
    await ingestThroughLane(fresh, {
      traces: [traceBody()],
      logs: [logsBody()],
      events: [eventsBody()],
    });
    // Queued as sent (ADR-0024): the rows hold the requests until a worker stores them.
    assert.equal(await count(fresh, "ingest_batches"), 3);
    assert.equal(await count(fresh, "otel_spans"), 0);

    const deps = persistDeps(fresh);
    const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
    await drainIngestBatches(
      laneStore(fresh),
      (batch) =>
        persistIngestBatch(batch, {
          ...deps,
          traces: { ...deps.traces, redaction },
          logs: { ...deps.logs, redaction },
          events: { ...deps.events, redaction },
        }),
      { perProject: 0, maxAttempts: 5, max: 10_000, log: silent },
    );

    assert.ok((await count(fresh, "otel_spans")) >= 2);
    assert.equal(await count(fresh, "otel_logs"), 1);
    // The search event, and the events a trace gives.
    assert.ok((await count(fresh, "trace_events")) >= 1);
    await assertNothingSentIsStored(fresh);
    assert.equal(await count(fresh, "otlp_raw_exports"), 0);
    const { rows } = await fresh.client.query<{ status: string; bytes: number }>(
      "select status, length(body)::int as bytes from ingest_batches",
    );
    assert.deepEqual(
      rows,
      [1, 2, 3].map(() => ({ status: "done", bytes: 0 })),
    );
  } finally {
    await fresh.client.close();
  }
});

test("a detector that fails on a value: the batch is stored, without the value", async () => {
  const fresh = await setupDeployment();
  try {
    await savePiiSettings(PROJECT_ID, ON, null, fresh.db as never);
    const broken: PiiDetector = {
      id: "broken",
      detect: () => {
        throw new Error("a rule broke");
      },
    };
    const failures: unknown[] = [];
    const redaction = redactionOf(fresh, {
      detectors: [broken],
      captureFailure: (error) => failures.push(error),
    });
    assert.equal((await sendTraces(fresh, redaction)).status, 202);
    assert.ok((await count(fresh, "otel_spans")) >= 2);
    await assertNothingSentIsStored(fresh);
    assert.ok((await tablesWith(fresh, "[REDACTION_FAILED]")).length > 0);
    assert.equal(failures.length, 1);
  } finally {
    await fresh.client.close();
  }
});

test("a detector that cannot be reached: nothing is stored, and the sender is told to retry", async () => {
  const fresh = await setupDeployment();
  try {
    await savePiiSettings(PROJECT_ID, ON, null, fresh.db as never);
    const down: PiiDetector = {
      id: "model",
      detect: () => {
        throw new PiiDetectorUnavailableError("model");
      },
    };
    const redaction = redactionOf(fresh, { detectors: [down] });
    assert.equal((await sendTraces(fresh, redaction)).status, 500);
    const logs = await handleLogsRequest(
      ingestRequest("logs", logsBody()),
      logsRouteDeps(fresh, { redaction }),
    );
    assert.equal(logs.status, 500);
    const events = await handleRuntimeEventsRequest(
      ingestRequest("events", eventsBody()),
      eventsRouteDeps(fresh, { redaction }),
    );
    assert.equal(events.status, 500);
    for (const table of ["otel_spans", "events", "otel_logs", "trace_events", "otlp_raw_exports"]) {
      assert.equal(await count(fresh, table), 0, table);
    }
  } finally {
    await fresh.client.close();
  }
});

test("a switch that cannot be read: nothing is stored, and the sender is told to retry", async () => {
  const fresh = await setupDeployment();
  try {
    await savePiiSettings(PROJECT_ID, ON, null, fresh.db as never);
    // The edition's flags do not answer: ingest reads the switch as the routes do.
    const redaction = redactionOf(fresh, {
      available: (projectId) =>
        piiRedactionDecided(
          { projectId },
          {
            config: resolveConfig(),
            edition: "Ratel",
            port: {
              enabled: async () => {
                throw new Error("flags are down");
              },
            },
          },
        ),
    });
    assert.equal((await sendTraces(fresh, redaction)).status, 500);
    const logs = await handleLogsRequest(
      ingestRequest("logs", logsBody()),
      logsRouteDeps(fresh, { redaction }),
    );
    assert.equal(logs.status, 500);
    const events = await handleRuntimeEventsRequest(
      ingestRequest("events", eventsBody()),
      eventsRouteDeps(fresh, { redaction }),
    );
    assert.equal(events.status, 500);
    for (const table of ["otel_spans", "events", "otel_logs", "trace_events", "otlp_raw_exports"]) {
      assert.equal(await count(fresh, table), 0, table);
    }
  } finally {
    await fresh.client.close();
  }
});
