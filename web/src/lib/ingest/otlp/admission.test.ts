import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import type { TraceAdmission, TraceMeteringPort } from "@/lib/contracts/trace-metering";
import type { Envelope } from "@/lib/ingest/queue/envelope";
import type { ApiKey } from "@/lib/platform/projects/schema";
import { createSpanRateLimits } from "./admission";
import { handleTracesRequest, type TracesHandlerDeps } from "./route-handler";

/**
 * The admission port at the OTLP door (RAT-2276): an organization whose new traces would all be
 * dropped is refused before anything is read, published or stored, and an organization with a
 * span rate is held to it across its projects.
 */

const SECRET_KEY = {
  id: "key-1",
  projectId: "proj-1",
  lastUsedAt: new Date(),
  scopes: ["*"],
  revokedAt: null,
  expiresAt: null,
} as ApiKey;

/** `spans` spans of one trace, as stock OTLP JSON. */
function body(spans: number, traceId = "a".repeat(32)): string {
  const list = Array.from({ length: spans }, (_, i) => ({
    traceId,
    spanId: String(i + 1).padStart(16, "0"),
    name: "chat gpt-5.5",
    kind: 3,
    startTimeUnixNano: "1751800000000000000",
    endTimeUnixNano: "1751800000200000000",
    attributes: [{ key: "gen_ai.operation.name", value: { stringValue: "chat" } }],
  }));
  return JSON.stringify({
    resourceSpans: [{ scopeSpans: [{ scope: { name: "x" }, spans: list }] }],
  });
}

interface SetupOptions {
  admission?: TraceAdmission | (() => Promise<TraceAdmission>) | null;
  metered?: boolean;
  writer?: boolean;
  key?: ApiKey;
  keys?: Record<string, ApiKey>;
}

function setup(options: SetupOptions = {}) {
  const { admission = null, metered = true, writer = false } = options;
  let clock = 0;
  const asked: string[] = [];
  const metered_: string[] = [];
  const published: Envelope[] = [];
  const stored: string[] = [];
  const warnings: string[] = [];
  const traceMetering: TraceMeteringPort = {
    isMetered: async () => metered,
    meterTraceBatch: async (scope, spansByTrace) => {
      metered_.push(scope.projectId);
      return new Map([...spansByTrace.keys()].map((id) => [id, "analyzed" as const]));
    },
    ...(admission
      ? {
          admission: async (scope) => {
            asked.push(`${scope.organization.id}/${scope.projectId}`);
            return typeof admission === "function" ? admission() : admission;
          },
        }
      : {}),
  };
  const deps = {
    scope: "ingest:traces",
    isDbConfigured: () => true,
    hashApiKey: (s: string) => s,
    findActiveApiKeyByHash: async (hash: string) =>
      options.keys?.[hash] ?? options.key ?? SECRET_KEY,
    touchApiKey: async () => {},
    insertEventsWithMetrics: async (_p: string, rows: unknown[]) => rows.length,
    insertTraceEvents: async (_p: string, rows: unknown[]) => ({ accepted: rows.length }),
    insertOtelSpans: async (p: string, rows: unknown[]) => {
      stored.push(...rows.map(() => p));
      return { accepted: rows.length };
    },
    agentSpanDedupe: { findTracesWithModelCalls: async () => new Set() },
    traceTurns: { enqueueBuild: async () => null, scheduleProjectDrain: () => {} },
    getOrganizationByProjectId: async () => ({ id: "org-1" }),
    checkEventQuota: async () => ({ ok: true }),
    incrementEventUsage: async () => {},
    traceMetering,
    spanRateLimits: createSpanRateLimits(() => clock),
    logError: () => {},
    logWarn: (message: string) => warnings.push(message),
    ingestLog: { lookupLabels: async () => null },
    ...(writer
      ? {
          ingestWriter: {
            enabled: () => true,
            publish: async (envelope: Envelope) => {
              published.push(envelope);
            },
            organizationIdOf: async () => "org-1",
          },
        }
      : {}),
  } as unknown as TracesHandlerDeps;
  const send = (spans: number, key = "rtl_key") =>
    handleTracesRequest(
      new Request("http://localhost/api/v1/traces", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: body(spans),
      }),
      deps,
    );
  const sendGzipped = (spans: number) => {
    const gzipped = gzipSync(body(spans));
    return {
      gzipped,
      response: handleTracesRequest(
        new Request("http://localhost/api/v1/traces", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
            Authorization: "Bearer rtl_key",
          },
          body: gzipped,
        }),
        deps,
      ),
    };
  };
  const advance = (ms: number) => {
    clock += ms;
  };
  return { send, sendGzipped, advance, asked, metered: metered_, published, stored, warnings };
}

const REFUSE: TraceAdmission = { refuseNewTraces: true, spanRate: null };
const RATE: TraceAdmission = { refuseNewTraces: false, spanRate: { perMinute: 6, burst: 6 } };

test("an organization whose new traces would all be dropped gets 429 and nothing is metered or stored", async () => {
  const { send, metered, stored } = setup({ admission: REFUSE });
  const response = await send(2);
  assert.equal(response.status, 429);
  assert.ok(Number(response.headers.get("retry-after")) > 0, "says when to come back");
  assert.equal(((await response.json()) as { reason: string }).reason, "trace_allowance");
  assert.deepEqual(metered, [], "the meter is never asked");
  assert.deepEqual(stored, []);
});

test("with the Kafka writer on, a refused organization's export is never published", async () => {
  const { send, published } = setup({ admission: REFUSE, writer: true });
  assert.equal((await send(2)).status, 429);
  assert.equal(published.length, 0);
});

test("a span rate admits exports up to the burst, then answers 429 with Retry-After", async () => {
  const { send, stored } = setup({ admission: RATE });
  assert.equal((await send(3)).status, 202);
  assert.equal((await send(3)).status, 202);
  const refused = await send(3);
  assert.equal(refused.status, 429);
  assert.ok(Number(refused.headers.get("retry-after")) >= 1);
  assert.equal(((await refused.json()) as { reason: string }).reason, "span_rate");
  assert.equal(stored.length, 6, "only the admitted spans are stored");
});

test("the span rate refills with time", async () => {
  const { send, advance } = setup({ admission: RATE });
  assert.equal((await send(6)).status, 202);
  assert.equal((await send(3)).status, 429);
  advance(30_000);
  assert.equal((await send(3)).status, 202, "half a minute refills three of six a minute");
});

test("the span rate counts the organization, not the project or the key", async () => {
  const other = { ...SECRET_KEY, id: "key-2", projectId: "proj-2" } as ApiKey;
  const { send } = setup({ admission: RATE, keys: { k1: SECRET_KEY, k2: other } });
  assert.equal((await send(6, "k1")).status, 202);
  assert.equal((await send(1, "k2")).status, 429, "a second project of the same org shares it");
});

test("with the Kafka writer on, the span rate holds before publishing, and the body goes as sent", async () => {
  const { send, published } = setup({ admission: RATE, writer: true });
  assert.equal((await send(6)).status, 202);
  assert.equal((await send(1)).status, 429);
  assert.equal(published.length, 1);
  assert.equal(
    new TextDecoder().decode(published[0]?.body),
    body(6),
    "the published body is the request's own bytes",
  );
});

test("with the Kafka writer on, a gzipped export is counted after inflating and published still gzipped", async () => {
  const { sendGzipped, published } = setup({ admission: RATE, writer: true });
  const first = sendGzipped(6);
  assert.equal((await first.response).status, 202);
  assert.deepEqual(Buffer.from(published[0]?.body ?? []), first.gzipped);
  assert.equal((await sendGzipped(1).response).status, 429, "the six inflated spans were counted");
});

test("an ingest-only key keeps its own limits: the organization's span rate does not apply", async () => {
  const shared = { ...SECRET_KEY, id: "key-3", scopes: ["ingest:traces"] } as ApiKey;
  const { send } = setup({ admission: RATE, key: shared });
  assert.equal((await send(6)).status, 202);
  assert.equal((await send(6)).status, 202);
});

test("a failing admission admits the export and warns", async () => {
  const { send, warnings } = setup({
    admission: async () => {
      throw new Error("billing read failed");
    },
  });
  assert.equal((await send(2)).status, 202);
  assert.equal(warnings.length, 1);
});

test("an organization that is not metered is never asked", async () => {
  const { send, asked } = setup({ admission: REFUSE, metered: false });
  assert.equal((await send(2)).status, 202);
  assert.deepEqual(asked, []);
});

test("an edition without admission ingests as before", async () => {
  const { send, asked } = setup({ admission: null });
  assert.equal((await send(2)).status, 202);
  assert.deepEqual(asked, []);
});
