import { type Config, getConfig } from "@/config";
import { clickHouseReadyForReads } from "@/lib/platform/clickhouse/client";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import { getLogger } from "@/lib/platform/logger";

/**
 * Which store answers a read of the Overview map (RTL-17, RTL-18, ADR-0025 stage 5): the agents
 * activity, the MCP servers and the calls per agent and server. One pair of switches decides
 * all of them, so one switch moves the whole map.
 *
 * - `agentsClickhouse` on: ClickHouse answers. A ClickHouse read that fails answers from Postgres
 *   and logs `<read>_clickhouse_failed`.
 * - `agentsClickhouseShadow` on: a sample of reads ({@link SHADOW_SAMPLE}) also reads the other
 *   store, after the answer, and logs `<read>_shadow_same` (debug) or `<read>_shadow_diff` /
 *   `_failed` (warn). The answer never changes.
 * - Both are off when the deployment cannot read ClickHouse: no `CLICKHOUSE_URL`, or migrations of
 *   the telemetry tables not complete (`clickHouseReadyForReads`).
 */

export type TelemetryStore = "postgres" | "clickhouse";

export interface SwitchSubject {
  organizationId?: string;
  projectId: string;
}

/** The share of reads the shadow mode also reads from the other store. */
export const SHADOW_SAMPLE = 0.1;

export interface ShadowObservation {
  /** The read: `agents_activity`, `mcp_servers` or `agent_mcp_calls`. */
  read: string;
  projectId: string;
  outcome: "same" | "different" | "failed";
  answered: TelemetryStore;
  /** The parts that differ, named by the read's comparison. */
  differences: string[];
  answerMs: number;
  shadowMs: number;
  /** The shadow read's error, when it failed. */
  error?: string;
}

export interface SwitchDeps {
  config: Partial<Pick<Config, "telemetry">>;
  flags: Partial<FeatureFlagDeps>;
  /** A number in [0, 1): a read is shadowed when it is under {@link SHADOW_SAMPLE}. */
  random: () => number;
  /** Where a shadow outcome goes: the log by default. */
  shadow: (observation: ShadowObservation) => void;
  /** Where a failed ClickHouse answer goes before Postgres answers: the log by default. */
  failed: (error: unknown, read: string) => void;
  /** Receives each shadow read, which nobody awaits. Tests await them. */
  track: (work: Promise<unknown>) => void;
}

/** One read in both stores. Its first argument is the project. */
export interface SwitchedRead<A extends [string, ...unknown[]], R> {
  name: string;
  postgres: (...args: A) => Promise<R>;
  /** The ClickHouse reader: null when the deployment has no client. */
  clickhouse: () => Promise<((...args: A) => Promise<R>) | null>;
  /** The Postgres reader of a shadow read: its own bounded read, since the caller's may be over. */
  shadowPostgres: (...args: A) => Promise<R>;
  /** The parts of two answers that differ, as the page shows them; none when they agree. */
  compare: (answer: R, shadow: R) => string[];
}

const log = getLogger("views.clickhouse-switch");

export const DEFAULT_SWITCH_DEPS: SwitchDeps = {
  config: configLazily(),
  flags: {},
  random: Math.random,
  shadow: logShadow,
  failed: (error, read) =>
    log.warn({ event: `${read}_clickhouse_failed`, error: errorText(error) }),
  track: () => undefined,
};

/** The read of a subject: ClickHouse or Postgres, by the switches, with the shadow mode. */
export function switchedRead<A extends [string, ...unknown[]], R>(
  read: SwitchedRead<A, R>,
  subject: SwitchSubject,
  overrides: Partial<SwitchDeps> = {},
): (...args: A) => Promise<R> {
  const deps: SwitchDeps = { ...DEFAULT_SWITCH_DEPS, ...overrides };
  return async (...args) => {
    const ready = clickHouseReadyForReads(deps.config);
    const [useClickHouse, shadowOn] = ready
      ? await Promise.all([
          featureEnabled("agentsClickhouse", subject, deps.flags),
          featureEnabled("agentsClickhouseShadow", subject, deps.flags),
        ])
      : [false, false];
    const started = Date.now();
    let answered: TelemetryStore = "postgres";
    let answer: { rows: R } | null = null;
    if (useClickHouse) {
      try {
        const clickhouse = await read.clickhouse();
        if (clickhouse) {
          answer = { rows: await clickhouse(...args) };
          answered = "clickhouse";
        }
      } catch (error) {
        deps.failed(error, read.name);
      }
    }
    answer ??= { rows: await read.postgres(...args) };
    const answerMs = Date.now() - started;
    if (shadowOn && deps.random() < SHADOW_SAMPLE) {
      const other = answered === "postgres" ? read.clickhouse : async () => read.shadowPostgres;
      // Never awaited: the shadow read changes neither the answer nor its time.
      deps.track(shadowRead(read, other, args, answer.rows, { answered, answerMs }, deps));
    }
    return answer.rows;
  };
}

/** Rows as text, sorted: two answers whose ties come in another order compare the same. */
export function sortedText<T>(values: readonly T[]): string {
  return JSON.stringify(values.map((value) => JSON.stringify(value)).sort());
}

// — Helpers ——————————————————————————————————————————————————————————————————

async function shadowRead<A extends [string, ...unknown[]], R>(
  read: SwitchedRead<A, R>,
  other: () => Promise<((...args: A) => Promise<R>) | null>,
  args: A,
  answer: R,
  answeredBy: { answered: TelemetryStore; answerMs: number },
  deps: SwitchDeps,
): Promise<void> {
  const started = Date.now();
  const observation = { read: read.name, projectId: args[0], ...answeredBy };
  try {
    const source = await other();
    if (!source) return;
    const differences = read.compare(answer, await source(...args));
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

function logShadow(observation: ShadowObservation): void {
  const { read, outcome } = observation;
  if (outcome === "same") log.debug({ event: `${read}_shadow_same`, ...observation });
  else
    log.warn({
      event: `${read}_shadow_${outcome === "failed" ? "failed" : "diff"}`,
      ...observation,
    });
}

/** The deployment's config, read when a read asks for it (tests reset it between cases). */
function configLazily(): Partial<Pick<Config, "telemetry">> {
  return {
    get telemetry() {
      return getConfig().telemetry;
    },
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
