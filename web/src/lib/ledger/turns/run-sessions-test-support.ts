import assert from "node:assert/strict";
import { type PersistSpansDeps, persistDecodedSpans } from "@/lib/ingest/otlp/ingest-spans";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import { type SettleRequest, settleRunSessions } from "@/lib/ingest/otlp/run-sessions";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { type BuildJobDeps, buildProjectTraceTurns } from "@/lib/ledger/turns/build-job";
import {
  closeIdleTraceTurns,
  getTraceTurnsCursor,
  listTurnEventHits,
  listTurnEventsPage,
  loadReloadableTurns,
  loadRunTraceTurns,
  writeTurnPage,
} from "@/lib/ledger/turns/queries";
import type { getDb } from "@/lib/platform/db/client";

/** The exports of one agent run and their way through ingest and the turn build, for tests. */

export const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
export const TRACE = "a".repeat(32);
const ROOT_ID = "1".repeat(16);
export const SESSION = "conv-1";
export const T0 = Date.now() - 2 * 3_600_000;

export type Db = ReturnType<typeof getDb>;

export function span(
  n: number,
  overrides: Partial<DecodedSpan> & { attributes: AttrMap },
): DecodedSpan {
  return {
    traceId: TRACE,
    spanId: n.toString(16).repeat(16),
    parentSpanId: n === 1 ? null : ROOT_ID,
    name: "span",
    kind: 1,
    startUnixMs: T0 + (n - 1) * 100,
    endUnixMs: T0 + (n - 1) * 100 + 80,
    events: [],
    statusCode: 0,
    resourceAttributes: { "service.name": "order-service" },
    scopeName: "test",
    ...overrides,
  };
}

const inSession = (id: string | null): AttrMap => (id ? { "gen_ai.conversation.id": id } : {});

export const workflow = (session: string | null = null, attributes: AttrMap = {}) =>
  span(1, {
    name: "invoke_workflow order-sync",
    endUnixMs: T0 + 4_000,
    attributes: {
      "gen_ai.operation.name": "invoke_workflow",
      "gen_ai.agent.name": "order-sync",
      ...inSession(session),
      ...attributes,
    },
  });
export const agent = (session: string | null = null) =>
  span(2, {
    name: "invoke_agent pricing",
    attributes: {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "pricing",
      ...inSession(session),
    },
  });
export const chat = (session: string | null = null, n = 3) =>
  span(n, {
    name: "chat test-model",
    kind: 3,
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "test-model",
      "gen_ai.usage.input_tokens": 10,
      "gen_ai.usage.output_tokens": 5,
      ...inSession(session),
    },
  });
export const tool = (session: string | null = null, n = 4) =>
  span(n, {
    name: "execute_tool get_order",
    attributes: {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "get_order",
      ...inSession(session),
    },
  });

export interface SendOptions {
  flag?: boolean;
  projectId?: string;
  /** PII Redaction of the export; absent, nothing is redacted. */
  redaction?: PersistSpansDeps["redaction"];
  /** The project's own session id keys (ADR-0026). */
  sessionKeys?: readonly string[];
}

/** One export, stored as the traces route stores it. Returns how many builds it asked for. */
export async function send(
  db: Db,
  spans: DecodedSpan[],
  { flag = true, projectId = PROJECT_ID, redaction, sessionKeys }: SendOptions = {},
): Promise<number> {
  let builds = 0;
  const deps = {
    insertEventsWithMetrics: async (_projectId: string, rows: unknown[]) => rows.length,
    insertTraceEvents: (id: string, rows: Parameters<typeof insertTraceEvents>[1]) =>
      insertTraceEvents(id, rows, db),
    insertOtelSpans: (
      id: string,
      rows: Parameters<typeof insertOtelSpans>[1],
      _db: unknown,
      options?: Parameters<typeof insertOtelSpans>[3],
    ) => insertOtelSpans(id, rows, db, options),
    settleRunSessions: (id: string, request: SettleRequest) => settleRunSessions(id, request, db),
    traceTurns: {
      enqueueBuild: async () => {
        builds += 1;
        return null;
      },
      scheduleProjectDrain: () => {},
    },
    agentRunsEnabled: async () => flag,
    agentSpanDedupe: null,
    redaction,
    attributeMappings: async () => (sessionKeys ? { session: sessionKeys } : {}),
    logError: (message: string, error: unknown) => assert.fail(`${message}: ${String(error)}`),
    captureFailure: () => {},
  } as unknown as PersistSpansDeps;
  const context = { projectId, organization: null, endpoint: "/v1/traces" };
  const stored = await persistDecodedSpans(structuredClone(spans), context, deps);
  assert.ok(stored.ok);
  return builds;
}

export async function build(db: Db, { flag = true, projectId = PROJECT_ID }: SendOptions = {}) {
  const deps: Partial<BuildJobDeps> = {
    now: () => new Date(Date.now() + 10_000),
    readsAgentRuns: async () => flag,
    getCursor: (p) => getTraceTurnsCursor(p, db),
    listEvents: (p, since, _db, limit, types) => listTurnEventsPage(p, since, db, limit, types),
    listHits: (ids) => listTurnEventHits(ids, db),
    loadTurns: (p, sessions, keys, reach) => loadReloadableTurns(p, sessions, keys, reach, db),
    loadRunTurns: (p, traceIds, runIds) => loadRunTraceTurns(p, traceIds, runIds, db),
    writePage: (input) => writeTurnPage(input, db),
    closeIdle: (p, before, now) => closeIdleTraceTurns(p, before, now, db),
    enqueueBuild: async () => null,
    enqueueReading: async () => null,
    onBacklogDrained: async () => null,
    onBacklogProgress: async () => null,
    observability: { trackSystemEvent: async () => {} },
    salt: "test-salt",
  };
  await buildProjectTraceTurns(projectId, deps);
}

/** Each export stored, with the build that runs after it. */
export async function deliver(db: Db, exports: DecodedSpan[][], options: SendOptions = {}) {
  for (const spans of exports) {
    await send(db, spans, options);
    await build(db, options);
  }
}
