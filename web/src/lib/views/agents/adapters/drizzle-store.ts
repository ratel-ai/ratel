import { type SQL, sql } from "drizzle-orm";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { dailySeries, windowDays } from "../../project-entities/days";
import {
  type AgentOverride,
  applyOverrideChange,
  canonicalKey,
  displayNameOf,
  isEmptyOverride,
  type OverrideView,
  overrideView,
  sourceKeys,
} from "../domain/overrides";
import {
  type AgentActivity,
  type AgentHandoff,
  type AgentReadOptions,
  type AgentRow,
  type AgentToolStat,
  type AgentWindow,
  rateOf,
  roundMs,
  roundUsd,
} from "../domain/types";
import type {
  AgentActivitySource,
  AgentHandoffRow,
  AgentOverrideStore,
  AgentStatsRow,
  AgentStore,
} from "../ports/store";
import { clickHouseAgentActivity } from "./clickhouse-activity";
import {
  type AgentTelemetryReads,
  type AgentToolRow,
  clickHouseAgentReads,
} from "./clickhouse-agent-reads";

/**
 * The Agents page's store (RC-775). The spans and traces are read from ClickHouse
 * (`clickhouse-activity.ts`, `clickhouse-agent-reads.ts`; RTL-17, RTL-2248); the agent overrides
 * are in Postgres (`agent_overrides`).
 *
 * Overrides (RC-776) apply at read time: a merged key reads as its target inside the query (so
 * runs and percentiles are exact), then names and hidden flags decorate the rows. Stored spans are
 * never rewritten.
 */

type ReadDb = Pick<ReturnType<typeof getDb>, "execute">;
type WriteDb = Pick<ReturnType<typeof getDb>, "transaction">;

/**
 * `activity` reads the rows of `readActivity` (the list, the handoffs, the runs per day and the
 * environments); `telemetry` gives the other reads of the spans and traces. Both read the
 * process's ClickHouse client by default; a test passes its own.
 */
export function createDrizzleAgentStore(
  db: ReadDb,
  options: {
    activity?: AgentActivitySource;
    telemetry?: () => Promise<AgentTelemetryReads>;
  } = {},
): AgentStore {
  const activity = options.activity ?? defaultActivity;
  const telemetry = options.telemetry ?? defaultTelemetry;
  const listOverrides = async (projectId: string): Promise<AgentOverride[]> =>
    rowsOf<OverrideRow>(await db.execute(overridesQuery(projectId))).map(toOverride);
  const listAgentEnvironments = async (projectId: string, window: AgentWindow) =>
    (await telemetry()).environments(projectId, window);
  const readHandoffs = async (
    projectId: string,
    window: AgentWindow,
    view: OverrideView,
    sources?: readonly string[],
  ) => {
    const rows = await (await telemetry()).handoffs(projectId, window, view.merges, sources);
    return rows.map((row) => toHandoff(row, view));
  };
  const readStats = async (
    projectId: string,
    window: AgentWindow,
    view: OverrideView,
    sources?: readonly string[],
  ) => (await telemetry()).stats(projectId, window, view.merges, sources);
  const visible = (view: OverrideView, options: AgentReadOptions) => (key: string) =>
    options.showHidden === true || !view.hidden.has(key);

  return {
    async readActivity(projectId, window, options = {}): Promise<AgentActivity> {
      const view = overrideView(await listOverrides(projectId));
      const shown = visible(view, options);
      const rows = await activity(projectId, window, view.merges);
      return {
        agents: rows.agents
          .map((agent) => toAgentRow(agent, view))
          .filter((agent) => shown(agent.key)),
        environments: rows.environments,
        handoffs: rows.handoffs
          .map((edge) => toHandoff(edge, view))
          .filter((edge) => shown(edge.from) && shown(edge.to)),
        dailyRuns: dailySeries(rows.daily, windowDays(window)),
      };
    },
    listOverrides,
    listAgentEnvironments,
    async listHandoffs(projectId, window, options = {}) {
      const view = overrideView(await listOverrides(projectId));
      const shown = visible(view, options);
      return (await readHandoffs(projectId, window, view)).filter(
        (edge) => shown(edge.from) && shown(edge.to),
      );
    },
    async listAgents(projectId, window, options = {}) {
      const view = overrideView(await listOverrides(projectId));
      const [stats, environments] = await Promise.all([
        readStats(projectId, window, view),
        listAgentEnvironments(projectId, window),
      ]);
      const shown = visible(view, options);
      return {
        agents: stats.map((row) => toAgentRow(row, view)).filter((row) => shown(row.key)),
        environments,
      };
    },
    async getAgent(projectId, requested, window) {
      const view = overrideView(await listOverrides(projectId));
      const key = canonicalKey(view, requested);
      const sources = sourceKeys(view, key);
      const [agent] = (await readStats(projectId, window, view, sources)).map((row) =>
        toAgentRow(row, view),
      );
      if (!agent) return null;
      const ch = await telemetry();
      const [tools, servers, handoffs] = await Promise.all([
        ch.tools(projectId, sources, window),
        ch.servers(projectId, sources, window),
        readHandoffs(projectId, window, view, sources),
      ]);
      return {
        agent,
        tools: tools.map(toToolStat),
        mcpServers: servers.map((row) => ({
          server: row.server,
          calls: Number(row.calls),
          errors: Number(row.errors),
        })),
        callers: handoffs.filter((edge) => edge.to === key),
        callees: handoffs.filter((edge) => edge.from === key),
      };
    },
    async projectsWithAgents(projectIds, now) {
      if (projectIds.length === 0) return [];
      return (await telemetry()).projectsWithAgents(projectIds, now);
    },
  };
}

async function defaultTelemetry(): Promise<AgentTelemetryReads> {
  return clickHouseAgentReads(await telemetryReadClient());
}

/** The activity rows from the process's ClickHouse client (RTL-17). */
const defaultActivity: AgentActivitySource = async (projectId, window, merges) =>
  clickHouseAgentActivity(await telemetryReadClient())(projectId, window, merges);

/**
 * The override writes (RC-776). One change at a time, checked against the
 * project's other overrides under a per-project transaction lock, so two
 * concurrent merges cannot make a chain.
 */
export function createDrizzleAgentOverrideStore(db: WriteDb): AgentOverrideStore {
  return {
    changeOverride(projectId, change, actor) {
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`agent_overrides:${projectId}`}))`,
        );
        const current = rowsOf<OverrideRow>(await tx.execute(overridesQuery(projectId))).map(
          toOverride,
        );
        const result = applyOverrideChange(current, change);
        if (!result.ok) return result;
        const { override } = result;
        if (isEmptyOverride(override)) {
          await tx.execute(
            sql`delete from agent_overrides where project_id = ${projectId} and agent_key = ${override.agentKey}`,
          );
        } else {
          await tx.execute(sql`
            insert into agent_overrides (project_id, agent_key, display_name, hidden, merged_into, updated_by, updated_at)
            values (${projectId}, ${override.agentKey}, ${override.displayName}, ${override.hidden}, ${override.mergedInto}, ${actor}, now())
            on conflict (project_id, agent_key) do update set
              display_name = excluded.display_name, hidden = excluded.hidden, merged_into = excluded.merged_into,
              updated_by = excluded.updated_by, updated_at = excluded.updated_at
          `);
        }
        return result;
      });
    },
  };
}

// — Helpers ——————————————————————————————————————————————————————————————————

interface OverrideRow {
  agent_key: string;
  display_name: string | null;
  hidden: boolean;
  merged_into: string | null;
}

/** The project's agent overrides, at most a few hundred rows: one primary-key range read. */
export function overridesQuery(projectId: string): SQL {
  return sql`
    select agent_key, display_name, hidden, merged_into
    from agent_overrides
    where project_id = ${projectId}
    order by agent_key
  `;
}

function toOverride(row: OverrideRow): AgentOverride {
  return {
    agentKey: row.agent_key,
    displayName: row.display_name,
    hidden: row.hidden,
    mergedInto: row.merged_into,
  };
}

function toAgentRow(row: AgentStatsRow, view: OverrideView): AgentRow {
  const calls = Number(row.calls);
  const errors = Number(row.errors);
  return {
    key: row.key,
    ...(row.workflow ? { workflow: true } : {}),
    displayName: displayNameOf(view, row.key),
    hidden: view.hidden.has(row.key),
    mergedKeys: sourceKeys(view, row.key).slice(1),
    calls,
    errors,
    errorRate: rateOf(errors, calls),
    costUsd: roundUsd(row.cost_usd),
    p95Ms: roundMs(row.p95_ms),
    firstSeenAt: new Date(row.first_seen_at),
    lastSeenAt: new Date(row.last_seen_at),
  };
}

function toToolStat(row: AgentToolRow): AgentToolStat {
  const calls = Number(row.calls);
  const errors = Number(row.errors);
  return {
    tool: row.tool,
    calls,
    errors,
    errorRate: rateOf(errors, calls),
    p95Ms: roundMs(row.p95_ms),
  };
}

function toHandoff(row: AgentHandoffRow, view: OverrideView): AgentHandoff {
  return {
    from: row.from_key,
    to: row.to_key,
    fromName: displayNameOf(view, row.from_key),
    toName: displayNameOf(view, row.to_key),
    count: Number(row.count),
  };
}

function rowsOf<T>(result: unknown): T[] {
  return ((result as { rows?: unknown[] }).rows ?? (result as unknown[])) as T[];
}
