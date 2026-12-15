import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { isGrouped } from "@/lib/contracts/query";
import { loadStoredPropertyNames } from "@/lib/ingest/properties/store";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchResult, type DispatchSuccess, dispatchOperation } from "@/lib/mcp/dispatch";
import type { McpOperation } from "@/lib/mcp/registry";
import { buildRegistry } from "@/lib/mcp/registry";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { metricSeams, runQuery } from "@/lib/synthesis/metrics/query";
import { sqlQueryRunner } from "@/lib/synthesis/rql/query";
import { createRqlGate } from "@/lib/synthesis/rql/run";
import {
  createProcessRqlClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import type { TraceSummaryRow } from "@/lib/synthesis/traces/clickhouse-write";
import type { SealedDestination } from "@/lib/views/alerts/destinations";
import { loadWidget, runGroupedQuery } from "@/lib/views/dashboards/data";
// What these modules own is read through what they register.
import "@/lib/views/dashboards/data";
import { scorePresetTraces } from "@/lib/views/scorers/preset";
import { countLastWeek, previewScorer } from "@/lib/views/scorers/preview";
import { countMatchingTraces, latestMatchingTraces } from "@/lib/views/scorers/traces";
import type { MonitoringDeps } from "./deps";

export const ORG = "22222222-2222-4222-8222-222222222222";
export const PROJECT = "11111111-1111-4111-8111-111111111111";
export const OTHER = "33333333-3333-4333-8333-333333333333";
export const SECRET_KEY = "a-test-key-of-more-than-thirty-two-characters";
export const NOW = new Date("2026-11-24T12:00:00Z");

export const KEY_AUTH: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
};

/** A person of `ORG`, or of another organization. */
export function personAuth(role = "admin", organizationId = ORG): McpAuthContext {
  return {
    kind: "oauth",
    externalUserId: "user_1",
    userId: "u1",
    memberships: [
      {
        organizationId,
        role,
        organization: { id: organizationId, slug: "acme", effectivePlan: "pro" },
      },
    ],
  };
}

export interface Monitoring {
  client: PGlite;
  db: ReturnType<typeof getDb>;
  deps: MonitoringDeps;
  /** The state a test changes. */
  set: {
    channels: Awaited<ReturnType<MonitoringDeps["slack"]["listChannels"]>>;
    access: Awaited<ReturnType<MonitoringDeps["slack"]["channelAccess"]>>;
    post: Awaited<ReturnType<MonitoringDeps["slack"]["post"]>>;
  };
  posted: { destination: SealedDestination; text: string }[];
  events: { event: string; fields: Record<string, unknown> }[];
  /** A call as a client makes it, through dispatch. */
  call(id: string, params?: object, auth?: McpAuthContext): Promise<DispatchResult>;
  /** The data of a call that must succeed. */
  data<T = Record<string, unknown>>(id: string, params?: object): Promise<T>;
}

/** The monitoring tools over a real database, with Slack and telemetry in memory. */
export async function monitoring(
  operationsOf: (deps: MonitoringDeps) => McpOperation[],
): Promise<Monitoring> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'), ('${OTHER}', '${ORG}', 'Other', 'other');
  `);
  const db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  const set: Monitoring["set"] = {
    channels: { ok: true, channels: [], partial: false },
    access: { ok: true, teamId: "T1", name: "alerts" },
    post: { ok: true },
  };
  const events: Monitoring["events"] = [];
  const posted: Monitoring["posted"] = [];
  const preview = {
    latest: (...[p, t, n]: Parameters<typeof latestMatchingTraces>) =>
      latestMatchingTraces(p, t, n, db),
    count: (...[p, t, s]: Parameters<typeof countMatchingTraces>) =>
      countMatchingTraces(p, t, s, db),
    judge: async () => [],
    preset: (...[p, c, t, k]: Parameters<typeof scorePresetTraces>) =>
      scorePresetTraces(p, c, t, k, db),
  };
  const deps: MonitoringDeps = {
    db: () => db,
    previewScorer: (projectId, draft) => previewScorer(projectId, draft, preview),
    countLastWeek: (projectId, target) => countLastWeek(projectId, target, NOW, preview),
    runQuery: (projectId, query, scope) =>
      isGrouped(query)
        ? runGroupedQuery(projectId, query, scope, { db: db as never })
        : runQuery(projectId, query, scope, db),
    // The console's own read: it keeps a refusal of every kind.
    loadWidget: (projectId, widget, scope) => loadWidget(projectId, widget, scope, db as never),
    canSeal: () => true,
    secretKey: SECRET_KEY,
    slack: {
      appStatus: async () => ({ kind: "organization", clientId: "1.2" }),
      listChannels: async () => set.channels,
      channelAccess: async () => set.access,
      revoke: async () => {},
      post: async (destination, { text }) => {
        posted.push({ destination, text });
        return set.post;
      },
    },
    trackServerEvent: async (event, _context, fields) => {
      events.push({ event, fields: fields ?? {} });
    },
    now: () => NOW,
  };
  await runRqlOn(db);
  const registry = buildRegistry(operationsOf(deps));
  const call: Monitoring["call"] = (id, params = {}, auth = KEY_AUTH) =>
    dispatchOperation(id, params, {
      registry,
      auth,
      projectOwner: async (projectId) =>
        [PROJECT, OTHER].includes(projectId) ? { organizationId: ORG } : null,
    });
  return {
    client,
    db,
    deps,
    set,
    posted,
    events,
    call,
    async data(id, params) {
      const result = await call(id, params);
      if (!result.ok) throw new Error(`${id}: ${result.error}: ${result.message}`);
      return (result as DispatchSuccess).data as never;
    },
  };
}

/**
 * One settled trace of `PROJECT`, an hour before `NOW`, in the ClickHouse of the test process.
 * `_client` is the test's PGlite, which holds no trace data.
 */
export function insertTrace(
  _client: PGlite,
  traceId: string,
  durationMs = 100,
  failed = false,
  /** More columns of the summary (`toolCalls`, `finishReason`, …), or other values. */
  over: Partial<TraceSummaryRow> = {},
) {
  const at = new Date(NOW.getTime() - 3_600_000);
  return seedTraceSummaries([
    {
      projectId: PROJECT,
      traceId,
      startedAt: at,
      durationMs,
      hasError: failed,
      inputTokens: 1,
      outputTokens: 1,
      costUsd: "0",
      spansMaxReceivedAt: at,
      updatedAt: at,
      ...over,
    },
  ]);
}

/**
 * Empties the trace data of the test process's ClickHouse, which every test of a file shares
 * (one database per test process): what a `delete from otel_trace_summaries` did on PGlite.
 * With `projectId`, only that project's rows go.
 */
export async function clearTraceData(projectId?: string): Promise<void> {
  const clickHouse = testProcessClickHouse();
  if (!clickHouse) throw new Error("no test ClickHouse: run with the test preload");
  for (const table of [
    "spans",
    "logs",
    "traces",
    "scores",
    "trace_events",
    "trace_event_hits",
    "tool_calls",
    "model_calls",
  ])
    await clickHouse.client.command(
      projectId
        ? {
            query: `DELETE FROM ${table} WHERE project_id = {projectId:String}`,
            query_params: { projectId },
            clickhouse_settings: { lightweight_deletes_sync: "2" },
          }
        : { query: `TRUNCATE TABLE ${table}` },
    );
}

/** The rows of a ClickHouse table of the test process, `FINAL`: what a test reads back. */
export async function chTable<T = Record<string, unknown>>(
  table: string,
  columns: string,
  rest = "",
): Promise<T[]> {
  const clickHouse = testProcessClickHouse();
  if (!clickHouse) throw new Error("no test ClickHouse: run with the test preload");
  const result = await clickHouse.client.query({
    query: `SELECT ${columns} FROM ${table} FINAL ${rest}`,
    format: "JSONEachRow",
  });
  return (await result.json()) as T[];
}

/**
 * RQL over the ClickHouse of the test process, made once per process: every test of a file
 * shares its views and its user of RQL, which go with the throwaway server of the tests.
 */
let rql: Promise<RqlTestClickHouse> | undefined;

/** Kind `sql`: the RQL runner on ClickHouse, with the project's properties of this database. */
async function runRqlOn(db: ReturnType<typeof getDb>) {
  rql ??= createProcessRqlClickHouse();
  const { executor } = await rql;
  metricSeams.sql = sqlQueryRunner({
    run: { executor, gate: createRqlGate(), observe: async () => {} },
    properties: (projectId) => loadStoredPropertyNames(projectId, db),
  });
}
