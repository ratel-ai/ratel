import type { ClickHouseClient } from "@clickhouse/client";
import { clickHouse } from "@/lib/platform/clickhouse/client";
import { type BoundReadDb, withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import {
  SHADOW_SAMPLE,
  type ShadowObservation,
  type SwitchDeps,
  type SwitchSubject,
  sortedText,
  switchedRead,
} from "../project-entities/clickhouse-switch";
import { clickHouseAgentActivity } from "./adapters/clickhouse-activity";
import { createDrizzleAgentStore, postgresAgentActivity } from "./adapters/drizzle-store";
import { roundMs, roundUsd } from "./domain/types";
import type { AgentActivityRows, AgentActivitySource, AgentStore } from "./ports/store";

/**
 * Which store reads the agents activity (RTL-17): the list, the handoffs, the runs per day and
 * the environments of the Overview map, the Agents page and `list_agents`. The switches
 * `agentsClickhouse` and `agentsClickhouseShadow` decide, with a fallback to Postgres and the
 * shadow mode (`project-entities/clickhouse-switch.ts`). Its log events start with
 * `agents_activity_`.
 */

export type AgentActivitySubject = SwitchSubject;
export type AgentActivityShadowObservation = ShadowObservation;

/** The share of reads the shadow mode also reads from the other store. */
export const AGENTS_SHADOW_SAMPLE = SHADOW_SAMPLE;

export interface AgentActivityDeps extends SwitchDeps {
  /** The ClickHouse reader: the process's client by default; null without one. */
  clickhouse: () => Promise<AgentActivitySource | null>;
  /** The Postgres reader of a shadow read: its own bounded read, since the caller's may be over. */
  shadowPostgres: AgentActivitySource;
}

/** The ClickHouse client of the map's reads: the process's one by default; a test's own otherwise. */
export type ClickHouseClientSource = () => Promise<ClickHouseClient | null>;

/**
 * The agents store of a page or an operation: Postgres for everything, the activity from the
 * switch. `deps` are a test's switches and client.
 */
export function createAgentStore(
  db: BoundReadDb,
  subject: AgentActivitySubject,
  deps: Partial<SwitchDeps> & { client?: ClickHouseClientSource } = {},
): AgentStore {
  const { client = clickHouse, ...switches } = deps;
  return createDrizzleAgentStore(db, {
    activity: agentActivitySource(subject, postgresAgentActivity(db), {
      ...switches,
      clickhouse: async () => {
        const open = await client();
        return open ? clickHouseAgentActivity(open) : null;
      },
    }),
  });
}

/** The activity reader of a subject: ClickHouse or `postgres`, by the switches, with the shadow mode. */
export function agentActivitySource(
  subject: AgentActivitySubject,
  postgres: AgentActivitySource,
  overrides: Partial<AgentActivityDeps> = {},
): AgentActivitySource {
  const {
    clickhouse = defaultClickHouse,
    shadowPostgres = defaultShadowPostgres,
    ...switches
  } = overrides;
  return switchedRead(
    { name: "agents_activity", postgres, clickhouse, shadowPostgres, compare: compareActivity },
    subject,
    switches,
  );
}

/**
 * The parts of two activity reads that differ, as the page shows them: numbers rounded as the page
 * rounds them, rows sorted (ties may come in another order), and only the days of listed agents.
 */
export function compareActivity(a: AgentActivityRows, b: AgentActivityRows): string[] {
  const left = normalized(a);
  const right = normalized(b);
  return (["agents", "handoffs", "daily", "environments"] as const).filter(
    (part) => left[part] !== right[part],
  );
}

// — Helpers ——————————————————————————————————————————————————————————————————

async function defaultClickHouse(): Promise<AgentActivitySource | null> {
  const client = await clickHouse();
  return client ? clickHouseAgentActivity(client) : null;
}

const defaultShadowPostgres: AgentActivitySource = (projectId, window, merges) =>
  withStatementTimeout((db) => postgresAgentActivity(db)(projectId, window, merges), {
    operation: "agents_activity_shadow",
  });

function normalized(rows: AgentActivityRows) {
  const listed = new Set(rows.agents.map((row) => row.key));
  const days = new Map<string, number>();
  for (const row of rows.daily) {
    if (!listed.has(row.key)) continue;
    const id = JSON.stringify([row.key, Number(row.day)]);
    days.set(id, (days.get(id) ?? 0) + Number(row.count));
  }
  return {
    agents: sortedText(
      rows.agents.map((row) => [
        row.key,
        Number(row.calls),
        Number(row.errors),
        roundUsd(row.cost_usd),
        roundMs(row.p95_ms),
        new Date(row.first_seen_at).getTime(),
        new Date(row.last_seen_at).getTime(),
      ]),
    ),
    handoffs: sortedText(rows.handoffs.map((row) => [row.from_key, row.to_key, Number(row.count)])),
    daily: sortedText([...days].filter(([, count]) => count > 0)),
    environments: sortedText(rows.environments),
  };
}
