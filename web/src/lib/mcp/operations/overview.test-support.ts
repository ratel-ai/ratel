/**
 * The shared setup of the Overview's MCP integration tests (`overview.integration.test.ts`: the
 * layout, its history and who may change it; `overview-widgets.integration.test.ts`: one widget
 * and the dashboard widgets). Two files, so that each stays under the time limit of a file.
 */
import assert from "node:assert/strict";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import {
  defaultOverviewDeps,
  type OverviewOperationDeps,
  overviewOperations,
  overviewWriteOperations,
} from "@/lib/mcp/operations/overview";
import { buildRegistry } from "@/lib/mcp/registry";
import {
  type Db,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedFixtureEvents,
  seedLedgerTurns,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh, times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { loadFocusedOverview } from "@/lib/views/home/focused-load";
import { createDrizzleOverviewLayoutStore } from "@/lib/views/overview-layout/adapters/drizzle-store";
import { findDashboardWidget } from "@/lib/views/overview-layout/dashboard-widgets";
import {
  type DashboardItemRef,
  DEFAULT_LAYOUT,
  WIDGET_CATALOG,
} from "@/lib/views/overview-layout/domain/layout";
import { webLayoutReader } from "@/lib/views/overview-layout/readers";

/** The widgets offered without the Overview's setup, as these deps offer them. */
export const OVERVIEW_WIDGETS = WIDGET_CATALOG.map(({ id }) => id);

/** The Overview over MCP, against a database: one person's layout and one set of numbers with the web. */

export const NOW = new Date("2026-09-02T12:00:00Z");
export const ORGANIZATION = { id: ORGANIZATION_ID, name: "Acme", slug: "acme" };
export const PROJECT = { id: PROJECT_ID, name: "Agent", slug: "agent", isDemo: false };
export const membership = {
  organizationId: ORGANIZATION_ID,
  role: "member",
  organization: { id: ORGANIZATION_ID, slug: "acme", effectivePlan: "pro" },
};
export const person = (externalUserId: string): McpAuthContext => ({
  kind: "oauth",
  externalUserId,
  userId: `row-${externalUserId}`,
  memberships: [membership],
});
export const ANA = person("user_ana");
export const KEY: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT_ID,
  apiKeyId: "k1",
  scopes: ["*"],
  organization: membership.organization,
};

/**
 * The runs of every case. No case writes ClickHouse, so its events are written there once for the
 * file (a clear and a write of ClickHouse took most of each case); each case gets its own Postgres
 * with the turns.
 */
const FIXTURES = times(30, () => fresh().search(["create_task"]).invoke("create_task"));
let clickHouseSeeded: Promise<void> | undefined;

export async function setup(over: Partial<OverviewOperationDeps> = {}) {
  const { client, db } = await setupDb(undefined, {
    keepClickHouse: clickHouseSeeded !== undefined,
  });
  clickHouseSeeded ??= seedFixtureEvents(FIXTURES);
  await clickHouseSeeded;
  await seedLedgerTurns(db, FIXTURES);
  const store = () => createDrizzleOverviewLayoutStore(db);
  const deps: OverviewOperationDeps = {
    ...defaultOverviewDeps,
    getProject: (async (id: string) =>
      id === PROJECT_ID
        ? { ...PROJECT, organizationId: ORGANIZATION_ID }
        : null) as unknown as OverviewOperationDeps["getProject"],
    getOrganization: async () => ORGANIZATION,
    loadOverview: (input) => loadFocusedOverview({ ...input, db }),
    layoutStore: store,
    offeredWidgets: async () => WIDGET_CATALOG,
    needsYou: async () => async () => ({
      cards: [],
      settings: { showResolvedByOthers: true },
      limit: { allowed: true },
    }),
    dashboardWidget: (projectId, ref) => findDashboardWidget(projectId, ref, db as never),
    restricted: async () => false,
    clientName: async () => "claude-code",
    now: () => NOW,
    ...over,
  };
  const registry = buildRegistry([...overviewOperations(deps), ...overviewWriteOperations(deps)]);
  const call = (
    id: string,
    params: Record<string, unknown> = {},
    auth: McpAuthContext = ANA,
    forView = false,
  ) =>
    dispatchOperation(
      id,
      { projectId: PROJECT_ID, ...params },
      {
        registry,
        auth,
        forView,
        projectOwner: async (id) =>
          id === PROJECT_ID ? { organizationId: ORGANIZATION_ID } : null,
      },
    );
  return { client, db, call, web: webDeps(db, "user_ana"), store };
}

/** A loaded Overview with no widget's data, without a database. */
export const empty = ({ layout = DEFAULT_LAYOUT }: Parameters<typeof loadFocusedOverview>[0]) => ({
  project: PROJECT,
  root: "/",
  window: 7 as const,
  rangeParam: "7d" as const,
  lastEventAt: NOW,
  telemetryRead: true,
  hasTelemetry: true,
  tracesSeen: "in_window" as const,
  isometricMap: false,
  layout,
  metrics: null,
  topology: null,
  health: null,
  attention: null,
  alerts: null,
  tasks: null,
  needs_you: null,
  dashboards: null,
  context: null,
});

/** The web's own side: the session user of the console scope. */
export function webDeps(db: Db, externalId: string) {
  return {
    reader: webLayoutReader({
      scope: async (id) => ({ project: { id }, user: { externalId } }),
      restricted: async () => false,
    }),
    store: () => createDrizzleOverviewLayoutStore(db),
    offered: async () => WIDGET_CATALOG,
    dashboardWidget: (projectId: string, ref: DashboardItemRef) =>
      findDashboardWidget(projectId, ref, db as never),
    source: async () => ({ kind: "web" as const }),
  };
}

// biome-ignore lint/suspicious/noExplicitAny: a tool's JSON answer.
export function dataOf(result: Awaited<ReturnType<typeof dispatchOperation>>): any {
  assert.ok(result.ok, JSON.stringify(result));
  return result.data;
}

export const refusal = (result: Awaited<ReturnType<typeof dispatchOperation>>) =>
  result.ok ? null : [result.error, result.reason];
