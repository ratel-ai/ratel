import { type Config, getConfig } from "@/config";
import { clickHouseReadyForRql } from "@/lib/platform/clickhouse/client";

export { clickHouseReadyForRql };

import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import { getLogger } from "@/lib/platform/logger";
import { createClickHouseRqlExecutor, openRqlClickHouse } from "./adapters/clickhouse-executor";
import type { RqlTableName } from "./domain/catalog";
import { type RqlEngine, rqlEngine, sameRows } from "./domain/engine";
import type { RqlRunResult } from "./domain/run";
import type { RqlExecutor } from "./ports/executor";

/**
 * The switches of RQL on ClickHouse: `rqlClickhouse` chooses the engine of a run, and
 * `rqlClickhouseShadow` runs a sample of runs on the other engine too and logs a difference in
 * rows. Both are off when this deployment cannot run RQL on ClickHouse (no `CLICKHOUSE_URL` or no
 * `CLICKHOUSE_RQL_PASSWORD`): `RATEL_EXPERIMENTAL_FEATURES=1` turns every switch on, and must not
 * send RQL to a ClickHouse that is not there.
 */

export interface RqlEngineSubject {
  organizationId: string;
  projectId: string;
}

export interface RqlEngineDeps {
  config: Pick<Config, "telemetry">;
  flags: Partial<FeatureFlagDeps>;
}

/** Whether `rqlClickhouse` is on for the subject, on a deployment that can run it. */
export async function rqlClickHouseOn(
  subject: RqlEngineSubject,
  deps: Partial<RqlEngineDeps> = {},
): Promise<boolean> {
  if (!clickHouseReadyForRql(deps.config)) return false;
  return featureEnabled("rqlClickhouse", subject, deps.flags);
}

/** Whether `rqlClickhouseShadow` is on for the subject, on a deployment that can run it. */
export async function rqlShadowOn(
  subject: RqlEngineSubject,
  deps: Partial<RqlEngineDeps> = {},
): Promise<boolean> {
  if (!clickHouseReadyForRql(deps.config)) return false;
  // With ClickHouse as the only store, Postgres has no trace data to compare with.
  if (clickHouseOnlyFor(deps)) return false;
  return featureEnabled("rqlClickhouseShadow", subject, deps.flags);
}

/** The engine of one run: the switch, the table, an alert, the checked query. */
export async function chooseRqlEngine(
  run: { table: RqlTableName; alert: boolean; checked: boolean },
  subject: RqlEngineSubject,
  deps: Partial<RqlEngineDeps> = {},
): Promise<RqlEngine> {
  if (!run.checked) return "postgres";
  // With ClickHouse as the only store, Postgres has no trace data: each table RQL has on ClickHouse
  // answers from there, an alert's too, whatever the switch says.
  if (clickHouseOnlyFor(deps) && clickHouseReadyForRql(deps.config))
    return rqlEngine({ ...run, alert: false, clickhouse: true });
  // An alert never asks the switch: it stays on Postgres whatever it says.
  if (run.alert) return "postgres";
  return rqlEngine({ ...run, clickhouse: await rqlClickHouseOn(subject, deps) });
}

/** Whether ClickHouse is the only store of the trace data (`telemetry.clickhouse.only`). */
function clickHouseOnlyFor(deps: Partial<RqlEngineDeps>): boolean {
  return (deps.config ?? getConfig()).telemetry.clickhouse.only === true;
}

let shared: Promise<RqlExecutor | null> | undefined;

/** The process's ClickHouse executor of RQL, or null when the deployment has none. */
export async function clickHouseRqlExecutor(): Promise<RqlExecutor | null> {
  shared ??= (async () => {
    const settings = getConfig().telemetry.clickhouse;
    const client = await openRqlClickHouse(settings);
    if (!client || !settings.rqlPassword) return null;
    return createClickHouseRqlExecutor({ client, password: settings.rqlPassword });
  })();
  try {
    return await shared;
  } catch (error) {
    shared = undefined;
    throw error;
  }
}

/** The share of runs the shadow mode runs on the other engine too. */
export const RQL_SHADOW_SAMPLE = 0.1;

export interface RqlShadowObservation {
  projectId: string;
  table: RqlTableName;
  /** The engine whose answer was given. */
  answered: RqlEngine;
  outcome: "same" | "different" | "failed";
  answerRows: number;
  shadowRows: number;
  /** The error code of the shadow run, when it failed. */
  error?: string;
}

/**
 * Compares the answer of a run with the answer of the other engine and reports the outcome:
 * counts and codes only, never a row, a value or the query text.
 */
export function compareShadow(
  answer: RqlRunResult,
  shadow: RqlRunResult,
  run: { projectId: string; table: RqlTableName; answered: RqlEngine },
): RqlShadowObservation {
  const base = {
    ...run,
    answerRows: answer.ok ? answer.rows.length : 0,
    shadowRows: shadow.ok ? shadow.rows.length : 0,
  };
  if (!answer.ok || !shadow.ok) {
    const sameError = !answer.ok && !shadow.ok && answer.error.code === shadow.error.code;
    return {
      ...base,
      outcome: sameError ? "same" : "failed",
      ...(shadow.ok ? {} : { error: shadow.error.code }),
    };
  }
  return {
    ...base,
    outcome:
      answer.truncated === shadow.truncated && sameRows(answer.rows, shadow.rows)
        ? "same"
        : "different",
  };
}

/** Logs a shadow outcome: a difference or a failure as a warning, a match at debug. */
export function logShadow(observation: RqlShadowObservation): void {
  const log = getLogger("rql");
  if (observation.outcome === "same") log.debug({ event: "rql_shadow_same", ...observation });
  else log.warn({ event: "rql_shadow_diff", ...observation });
}
