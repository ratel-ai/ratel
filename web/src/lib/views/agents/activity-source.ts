import { type Config, getConfig } from "@/config";
import { clickHouse, clickHouseReadyForReads } from "@/lib/platform/clickhouse/client";
import { type BoundReadDb, withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import { getLogger } from "@/lib/platform/logger";
import { clickHouseAgentActivity } from "./adapters/clickhouse-activity";
import { createDrizzleAgentStore, postgresAgentActivity } from "./adapters/drizzle-store";
import { roundMs, roundUsd } from "./domain/types";
import type { AgentActivityRows, AgentActivitySource, AgentStore } from "./ports/store";

/**
 * Which store reads the agents activity (RTL-17, ADR-0025 stage 5): the list, the handoffs, the
 * runs per day and the environments of the Overview map, the Agents page and `list_agents`.
 *
 * - `agentsClickhouse` on: ClickHouse reads it. A ClickHouse read that fails answers from Postgres.
 * - `agentsClickhouseShadow` on: a sample of reads ({@link AGENTS_SHADOW_SAMPLE}) also reads the
 *   other store, after the answer, and logs `agents_activity_shadow_same` (debug) or
 *   `agents_activity_shadow_diff` / `_failed` (warn). The answer never changes.
 * - Both are off when the deployment cannot read ClickHouse: no `CLICKHOUSE_URL`, or migrations of
 *   the telemetry tables not complete (`clickHouseReadyForReads`).
 */

export type AgentActivityStore = "postgres" | "clickhouse";

export interface AgentActivitySubject {
  organizationId?: string;
  projectId: string;
}

/** The share of reads the shadow mode also reads from the other store. */
export const AGENTS_SHADOW_SAMPLE = 0.1;

export interface AgentActivityShadowObservation {
  projectId: string;
  outcome: "same" | "different" | "failed";
  answered: AgentActivityStore;
  /** The parts that differ: `agents`, `handoffs`, `daily`, `environments`. */
  differences: string[];
  answerMs: number;
  shadowMs: number;
  /** The shadow read's error, when it failed. */
  error?: string;
}

export interface AgentActivityDeps {
  config: Partial<Pick<Config, "telemetry">>;
  flags: Partial<FeatureFlagDeps>;
  /** The ClickHouse reader: the process's client by default; null without one. */
  clickhouse: () => Promise<AgentActivitySource | null>;
  /** The Postgres reader of a shadow read: its own bounded read, since the caller's may be over. */
  shadowPostgres: AgentActivitySource;
  /** A number in [0, 1): a read is shadowed when it is under {@link AGENTS_SHADOW_SAMPLE}. */
  random: () => number;
  /** Where a shadow outcome goes: the log by default. */
  shadow: (observation: AgentActivityShadowObservation) => void;
  /** Where a failed ClickHouse answer goes before Postgres answers: the log by default. */
  failed: (error: unknown) => void;
  /** Receives each shadow read, which nobody awaits. Tests await them. */
  track: (work: Promise<unknown>) => void;
}

const log = getLogger("agents.activity");

/** The agents store of a page or an operation: Postgres for everything, the activity from the switch. */
export function createAgentStore(db: BoundReadDb, subject: AgentActivitySubject): AgentStore {
  return createDrizzleAgentStore(db, {
    activity: agentActivitySource(subject, postgresAgentActivity(db)),
  });
}

/** The activity reader of a subject: ClickHouse or `postgres`, by the switches, with the shadow mode. */
export function agentActivitySource(
  subject: AgentActivitySubject,
  postgres: AgentActivitySource,
  overrides: Partial<AgentActivityDeps> = {},
): AgentActivitySource {
  const deps: AgentActivityDeps = { ...DEFAULT_DEPS, ...overrides };
  return async (projectId, window, merges) => {
    const ready = clickHouseReadyForReads(deps.config);
    const [useClickHouse, shadowOn] = ready
      ? await Promise.all([
          featureEnabled("agentsClickhouse", subject, deps.flags),
          featureEnabled("agentsClickhouseShadow", subject, deps.flags),
        ])
      : [false, false];
    const started = Date.now();
    let answered: AgentActivityStore = "postgres";
    let rows: AgentActivityRows | null = null;
    if (useClickHouse) {
      try {
        const clickhouse = await deps.clickhouse();
        if (clickhouse) {
          rows = await clickhouse(projectId, window, merges);
          answered = "clickhouse";
        }
      } catch (error) {
        deps.failed(error);
      }
    }
    rows ??= await postgres(projectId, window, merges);
    const answerMs = Date.now() - started;
    if (shadowOn && deps.random() < AGENTS_SHADOW_SAMPLE) {
      const other =
        answered === "postgres"
          ? () => deps.clickhouse()
          : async () => deps.shadowPostgres as AgentActivitySource | null;
      const answer = rows;
      // Never awaited: the shadow read changes neither the answer nor its time.
      deps.track(
        shadowRead(other, answer, answered, answerMs, { projectId, window, merges }, deps),
      );
    }
    return rows;
  };
}

/**
 * The parts of two activity reads that differ, as the page shows them: numbers rounded as the page
 * rounds them, rows sorted (ties may come in another order), and only the days of listed agents.
 */
export function compareActivity(a: AgentActivityRows, b: AgentActivityRows): string[] {
  const left = normalized(a);
  const right = normalized(b);
  return (["agents", "handoffs", "daily", "environments"] as const).filter(
    (part) => JSON.stringify(left[part]) !== JSON.stringify(right[part]),
  );
}

// — Helpers ——————————————————————————————————————————————————————————————————

const DEFAULT_DEPS: AgentActivityDeps = {
  config: getConfigLazily(),
  flags: {},
  clickhouse: async () => {
    const client = await clickHouse();
    return client ? clickHouseAgentActivity(client) : null;
  },
  shadowPostgres: (projectId, window, merges) =>
    withStatementTimeout((db) => postgresAgentActivity(db)(projectId, window, merges), {
      operation: "agents_activity_shadow",
    }),
  random: Math.random,
  shadow: logShadow,
  failed: (error) =>
    log.warn({ event: "agents_activity_clickhouse_failed", error: errorText(error) }),
  track: () => undefined,
};

async function shadowRead(
  other: () => Promise<AgentActivitySource | null>,
  answer: AgentActivityRows,
  answered: AgentActivityStore,
  answerMs: number,
  read: {
    projectId: string;
    window: Parameters<AgentActivitySource>[1];
    merges: ReadonlyMap<string, string>;
  },
  deps: AgentActivityDeps,
): Promise<void> {
  const started = Date.now();
  const observation = { projectId: read.projectId, answered, answerMs };
  try {
    const source = await other();
    if (!source) return;
    const rows = await source(read.projectId, read.window, read.merges);
    const differences = compareActivity(answer, rows);
    deps.shadow({
      ...observation,
      outcome: differences.length === 0 ? "same" : "different",
      differences,
      shadowMs: Date.now() - started,
    });
  } catch (error) {
    // A shadow read that throws is a fault of the shadow, never of the answer.
    try {
      deps.shadow({
        ...observation,
        outcome: "failed",
        differences: [],
        shadowMs: Date.now() - started,
        error: errorText(error),
      });
    } catch {
      // The log itself failed: nothing more to do.
    }
  }
}

function logShadow(observation: AgentActivityShadowObservation): void {
  if (observation.outcome === "same")
    log.debug({ event: "agents_activity_shadow_same", ...observation });
  else
    log.warn({
      event: `agents_activity_shadow_${observation.outcome === "failed" ? "failed" : "diff"}`,
      ...observation,
    });
}

function normalized(rows: AgentActivityRows) {
  const listed = new Set(rows.agents.map((row) => row.key));
  const byText = <T>(values: T[]) =>
    values
      .map((value) => JSON.stringify(value))
      .sort()
      .map((text) => JSON.parse(text) as T);
  const days = new Map<string, number>();
  for (const row of rows.daily) {
    if (!listed.has(row.key)) continue;
    const id = JSON.stringify([row.key, Number(row.day)]);
    days.set(id, (days.get(id) ?? 0) + Number(row.count));
  }
  return {
    agents: byText(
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
    handoffs: byText(rows.handoffs.map((row) => [row.from_key, row.to_key, Number(row.count)])),
    daily: byText([...days].filter(([, count]) => count > 0)),
    environments: [...rows.environments].sort(),
  };
}

/** The deployment's config, read when a read asks for it (tests reset it between cases). */
function getConfigLazily(): Partial<Pick<Config, "telemetry">> {
  return {
    get telemetry() {
      return getConfig().telemetry;
    },
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
