import { AsyncLocalStorage } from "node:async_hooks";
import { getConfig } from "@/config";

/**
 * The names both editions share for Ratel's own model calls as telemetry (ratel-cloud #410): the
 * tracer whose spans the self-telemetry export selects, and the project those calls must not be
 * traced for. A contract so the edition's model-call sites (`ee/`) and the core's export
 * (`lib/platform/otel/ratel-export.ts`) agree without importing each other.
 */

/** The tracer `trackModelCall` and agent runs (lib/platform/agent-run.ts) make their spans with; its scope is what the export selects on. */
export const MODEL_CALL_TRACER = "ratel-cloud/model-calls";

/**
 * The project the self-telemetry key writes to, if one is named: `selfTelemetry.projectId`
 * (RATEL_SELF_TELEMETRY_PROJECT_ID, `web/src/config.ts`). Model calls made while analysing that
 * project are not exported: they would feed its own labelling and intent jobs, and those jobs'
 * calls would come back again. Use `isSelfTelemetryProject` for that check.
 */
export function selfTelemetryProjectId(): string | undefined {
  return getConfig().selfTelemetry.projectId;
}

/**
 * Whether `projectId` is the self-telemetry project. Model calls (`lib/platform/model-call.ts`) and
 * MCP tool calls (`lib/mcp/telemetry/trace-tool-call.ts`) about that project make no span: the
 * span would land in the same project, change its windows and start more runs about it.
 */
export function isSelfTelemetryProject(projectId: string | null | undefined): boolean {
  const ownProject = selfTelemetryProjectId();
  return Boolean(ownProject) && projectId === ownProject;
}

/** Whose text a span may hold: every organization and every project that its call names. */
export type SpanSubject = {
  organizationIds: readonly string[];
  projectIds: readonly string[];
};

/** One place that names an organization and a project: a call's meta, a log context. */
export type SubjectIds = {
  organizationId?: string | null;
  projectId?: string | null;
};

/**
 * On the global symbol registry, because the call sites and the exporter run in two module
 * instances of one process (Next bundles the instrumentation apart from the routes).
 */
const SUBJECT = Symbol.for("ratel.self-telemetry.subject");
const NOBODY: SpanSubject = { organizationIds: [], projectIds: [] };
const textOf = new AsyncLocalStorage<readonly string[]>();

/**
 * Say whose text a self-telemetry span may hold. The text guard of the exports
 * (`lib/platform/otel/text-guard.ts`) reads it; it is not an attribute, so it is never exported.
 * Every id given counts: where a call and its log context name two organizations, both must be
 * allowed to export text. In an edition with a rule, a span without a subject exports no text.
 */
export function setSpanSubject(span: object, ...sources: readonly SubjectIds[]): void {
  const subject: SpanSubject = {
    organizationIds: idsOf([
      ...sources.map((source) => source.organizationId),
      ...(textOf.getStore() ?? []),
    ]),
    projectIds: idsOf(sources.map((source) => source.projectId)),
  };
  (span as { [SUBJECT]?: SpanSubject })[SUBJECT] = subject;
}

/**
 * Run work whose words can come from any of these organizations, whatever project each call names:
 * a user's agent reads in one organization and writes in another. Every span made inside is about
 * all of them. It ends with the work: words that the agent stores in another project, or asks that
 * project's agent about, are that project's own text from then on.
 */
export function withTextOf<T>(organizationIds: readonly string[], work: () => T): T {
  return textOf.run([...(textOf.getStore() ?? []), ...organizationIds], work);
}

/** The subject of a span; nobody when none was set. */
export function spanSubject(span: object): SpanSubject {
  return (span as { [SUBJECT]?: SpanSubject })[SUBJECT] ?? NOBODY;
}

function idsOf(values: readonly (string | null | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}
