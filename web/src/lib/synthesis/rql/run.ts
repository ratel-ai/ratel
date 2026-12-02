import type { Tracer } from "@opentelemetry/api";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import { getRqlPool, RQL_POOL_MAX } from "@/lib/platform/db/rql-pool";
import { getProjectById } from "@/lib/platform/projects/queries";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { createPgRqlExecutor } from "./adapters/pg-executor";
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
import type { RqlExecutor } from "./ports/executor";

/**
 * The entry point that runs RQL: a compiled query (`compileRql`) on the read-only path, for one
 * project. The default executor uses the RQL pool (`platform/db/rql-pool.ts`), never the primary
 * pool. A run takes a place of the pool for its organization before its connection
 * (`rqlPlaces`). Each run is one `feature.rql.run` span and one `feature.rql.query_run` event, with the
 * table, numbers and the outcome code only: never the query text or a literal.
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
  executor: RqlExecutor;
  gate: RqlGate;
  /** The places of the pool: `rqlPlaces`, of this process, by default. */
  places: RqlPlaces;
  /**
   * The organization of a project, the owner of its places of the pool: read from the project
   * by default, and kept. A project with none found is an organization of its own.
   */
  organizationOf: (projectId: string) => Promise<string | undefined>;
  timeoutMs: number;
  observe: (observation: RqlRunObservation) => Promise<void>;
  tracer?: Tracer;
}

/**
 * The places one project can hold on the RQL pool, on all its paths together: its console, its
 * agents' `run_rql` and its alert rules. Fewer than the connections of the pool, so one project
 * never holds every connection and another project still gets its answer.
 */
export const RQL_PLACES_PER_PROJECT =
  RQL_LIMITS.parallelConsoleQueriesPerProject +
  RQL_LIMITS.parallelQueriesPerProject +
  RQL_LIMITS.parallelAlertQueriesPerProject;
if (RQL_PLACES_PER_PROJECT >= RQL_POOL_MAX) {
  throw new Error(
    `One project can hold ${RQL_PLACES_PER_PROJECT} RQL queries, and the RQL pool has ${RQL_POOL_MAX} connections: give the pool more.`,
  );
}

/**
 * The places one organization can hold on the RQL pool, on all its projects and paths together:
 * its console and its agents' `run_rql`, and its alert rules in places of their own. Fewer than
 * the connections of the pool, so at least one place stays for the other organizations.
 */
export const RQL_PLACES_PER_ORGANIZATION =
  RQL_LIMITS.parallelQueriesPerOrganization + RQL_LIMITS.parallelAlertQueriesPerOrganization;
if (RQL_PLACES_PER_ORGANIZATION >= RQL_POOL_MAX) {
  throw new Error(
    `One organization can hold ${RQL_PLACES_PER_ORGANIZATION} RQL queries, and the RQL pool has ${RQL_POOL_MAX} connections: give the pool more.`,
  );
}

/** The caps of the places of the RQL pool: one place per connection. */
export const RQL_POOL_PLACES: RqlPlaceCaps = {
  total: RQL_POOL_MAX,
  perOrganization: RQL_LIMITS.parallelQueriesPerOrganization,
  alertsPerOrganization: RQL_LIMITS.parallelAlertQueriesPerOrganization,
};

/**
 * The places of the RQL pool, one set per process and for every path: a run holds one from before
 * its connection to its end, and the organizations take them in turns.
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
  const executor = deps.executor ?? createPgRqlExecutor(getRqlPool());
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
