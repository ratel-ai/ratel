import type { Tracer } from "@opentelemetry/api";
import { getConfig } from "@/config";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import { getProjectById } from "@/lib/platform/projects/queries";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { createClickHouseRqlExecutor, openRqlClickHouse } from "./adapters/clickhouse-executor";
import type { RqlTableName } from "./domain/catalog";
import {
  createRqlGate,
  createRqlPlaces,
  type RqlGate,
  type RqlPlaceCaps,
  type RqlPlaces,
} from "./domain/gate";
import { RQL_LIMITS } from "./domain/limits";
import {
  executeCompiled,
  type RqlCompiled,
  type RqlRunErrorCode,
  type RqlRunResult,
} from "./domain/run";
import { type RqlExecutor, RqlSetupError } from "./ports/executor";

/**
 * The entry point that runs RQL: a compiled query (`compileRql`) on ClickHouse, as the user of RQL
 * (`CLICKHOUSE_RQL_PASSWORD`), for one project. Alert rules run there too. A run takes a place for
 * its organization before its query (`rqlPlaces`). Each run is one `feature.rql.run` span and one
 * `feature.rql.query_run` event, with the table, numbers and the outcome code only: never the
 * query text or a literal.
 */

export type { RqlGate, RqlPlaceCaps, RqlPlaces } from "./domain/gate";
export { createRqlGate, createRqlPlaces } from "./domain/gate";
export type { RqlCompiled, RqlRunError, RqlRunErrorCode, RqlRunResult } from "./domain/run";
export { busyError } from "./domain/run";

export interface RqlRunOptions {
  projectId: string;
  /** An alert rule's query: it takes a place of the alert kind of its organization. */
  alert?: boolean;
}

/** What one run reports: no query text and no literal. */
export interface RqlRunObservation {
  projectId: string;
  table: RqlTableName;
  columnCount: number;
  rowCount: number;
  truncated: boolean;
  durationMs: number;
  outcome: "ok" | RqlRunErrorCode;
}

export interface RqlRunDeps {
  /** The executor of every run: the process's ClickHouse executor (`clickHouseRqlExecutor`) by default. */
  executor: RqlExecutor;
  gate: RqlGate;
  /** The places of RQL: `rqlPlaces`, of this process, by default. */
  places: RqlPlaces;
  /**
   * The organization of a project, the owner of its places: read from the project by default,
   * and kept. A project with none found is an organization of its own.
   */
  organizationOf: (projectId: string) => Promise<string | undefined>;
  timeoutMs: number;
  observe: (observation: RqlRunObservation) => Promise<void>;
  tracer?: Tracer;
}

/**
 * The RQL queries this process runs at the same time, for all organizations together: more than
 * the places one organization holds on all its projects and paths, so one organization never
 * holds them all.
 */
export const RQL_PARALLEL_QUERIES = 8;

/**
 * The places one project can hold, on all its paths together: its console, its agents' `run_rql`
 * and its alert rules. Fewer than `RQL_PARALLEL_QUERIES`, so one project never holds every place
 * and another project still gets its answer.
 */
export const RQL_PLACES_PER_PROJECT =
  RQL_LIMITS.parallelConsoleQueriesPerProject +
  RQL_LIMITS.parallelQueriesPerProject +
  RQL_LIMITS.parallelAlertQueriesPerProject;
if (RQL_PLACES_PER_PROJECT >= RQL_PARALLEL_QUERIES) {
  throw new Error(
    `One project can hold ${RQL_PLACES_PER_PROJECT} RQL queries, and this process runs ${RQL_PARALLEL_QUERIES}: give it more places.`,
  );
}

/**
 * The places one organization can hold, on all its projects and paths together: its console and
 * its agents' `run_rql`, and its alert rules in places of their own. Fewer than
 * `RQL_PARALLEL_QUERIES`, so at least one place stays for the other organizations.
 */
export const RQL_PLACES_PER_ORGANIZATION =
  RQL_LIMITS.parallelQueriesPerOrganization + RQL_LIMITS.parallelAlertQueriesPerOrganization;
if (RQL_PLACES_PER_ORGANIZATION >= RQL_PARALLEL_QUERIES) {
  throw new Error(
    `One organization can hold ${RQL_PLACES_PER_ORGANIZATION} RQL queries, and this process runs ${RQL_PARALLEL_QUERIES}: give it more places.`,
  );
}

/** The caps of the places of RQL: `RQL_PARALLEL_QUERIES` in the process. */
export const RQL_POOL_PLACES: RqlPlaceCaps = {
  total: RQL_PARALLEL_QUERIES,
  perOrganization: RQL_LIMITS.parallelQueriesPerOrganization,
  alertsPerOrganization: RQL_LIMITS.parallelAlertQueriesPerOrganization,
};

/**
 * The places of RQL, one set per process and for every path: a run holds one from before its
 * query to its end, and the organizations take them in turns.
 */
export const rqlPlaces = createRqlPlaces(RQL_POOL_PLACES);

/**
 * The gate of an agent's `run_rql`, one per process. It is also the gate of a direct `runRql`
 * that names none: the smallest cap of the interactive paths.
 */
export const rqlAgentGate = createRqlGate(RQL_LIMITS.parallelQueriesPerProject);

/** The gate of the console (dashboards, Explore, an alert preview, `get_dashboard`, `query_monitoring`), one per process. */
export const rqlConsoleGate = createRqlGate(RQL_LIMITS.parallelConsoleQueriesPerProject);

/**
 * The gate of a caller that holds the place of the project already: it entered the gate before
 * the compile, so a busy project is refused before its text costs a parse.
 */
export const placeHeld: RqlGate = { enter: () => () => {}, wait: async () => () => {} };

/** The gate of alert rules: apart from the interactive one, one query per project at a time. */
export const rqlAlertGate = createRqlGate(RQL_LIMITS.parallelAlertQueriesPerProject);

export async function runRql(
  compiled: RqlCompiled,
  options: RqlRunOptions,
  deps: Partial<RqlRunDeps> = {},
): Promise<RqlRunResult> {
  const observe = deps.observe ?? trackRun;
  const organizationOf = deps.organizationOf ?? organizationOfProject;
  return withFeatureSpan(
    "rql",
    "run",
    async (span) => {
      const started = performance.now();
      // A project whose organization is not found holds places as an organization of its own.
      const organizationId =
        (await organizationOf(options.projectId).catch(() => undefined)) ?? options.projectId;
      const executor = deps.executor ?? processRqlExecutor;
      const result = await executeCompiled(compiled, {
        projectId: options.projectId,
        organizationId,
        ...(options.alert ? { alert: true } : {}),
        executor,
        gate: deps.gate ?? rqlAgentGate,
        places: deps.places ?? rqlPlaces,
        timeoutMs: deps.timeoutMs ?? RQL_LIMITS.timeoutMs,
      });
      const observation: RqlRunObservation = {
        projectId: options.projectId,
        table: compiled.table,
        columnCount: compiled.columns.length,
        rowCount: result.ok ? result.rows.length : 0,
        truncated: result.ok && result.truncated,
        durationMs: Math.round(performance.now() - started),
        outcome: result.ok ? "ok" : result.error.code,
      };
      span.setAttributes({
        "project.id": observation.projectId,
        "rql.table": observation.table,
        "rql.column_count": observation.columnCount,
        "rql.row_count": observation.rowCount,
        "rql.truncated": observation.truncated,
        "rql.duration_ms": observation.durationMs,
        "rql.outcome": observation.outcome,
      });
      await observe(observation);
      return result;
    },
    { tracer: deps.tracer },
  );
}

/** What a run without `CLICKHOUSE_RQL_PASSWORD` fails with: the runner names the setting. */
const NO_RQL_PASSWORD =
  "CLICKHOUSE_RQL_PASSWORD is not set: RQL runs on ClickHouse as the user of RQL, and needs its password.";

let shared: Promise<RqlExecutor> | undefined;

/**
 * The process's ClickHouse executor of RQL, as the user of RQL. Without `CLICKHOUSE_URL` or
 * `CLICKHOUSE_RQL_PASSWORD` it throws an `RqlSetupError` that names the setting.
 */
export async function clickHouseRqlExecutor(): Promise<RqlExecutor> {
  shared ??= (async () => {
    const settings = getConfig().telemetry.clickhouse;
    const client = await openRqlClickHouse(settings);
    if (!client || !settings.rqlPassword) throw new RqlSetupError(new Error(NO_RQL_PASSWORD));
    return createClickHouseRqlExecutor({ client, password: settings.rqlPassword });
  })();
  try {
    return await shared;
  } catch (error) {
    shared = undefined;
    throw error;
  }
}

/** The default executor: opens the process's executor at its first run, inside the run. */
const processRqlExecutor: RqlExecutor = {
  async execute(run) {
    return (await clickHouseRqlExecutor()).execute(run);
  },
};

/** The organizations of the projects that ran RQL in this process: a project keeps its own. */
const organizations = new Map<string, string>();
const ORGANIZATIONS_KEPT = 10_000;

async function organizationOfProject(projectId: string): Promise<string | undefined> {
  const kept = organizations.get(projectId);
  if (kept) return kept;
  const project = await getProjectById(projectId);
  if (!project) return undefined;
  if (organizations.size >= ORGANIZATIONS_KEPT) organizations.clear();
  organizations.set(projectId, project.organizationId);
  return project.organizationId;
}

function trackRun(observation: RqlRunObservation): Promise<void> {
  return trackServerEvent(
    "feature.rql.query_run",
    { projectId: observation.projectId },
    {
      table: observation.table,
      column_count: observation.columnCount,
      row_count: observation.rowCount,
      truncated: observation.truncated,
      duration_ms: observation.durationMs,
      outcome: observation.outcome,
    },
  );
}
