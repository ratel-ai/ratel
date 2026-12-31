import { AsyncLocalStorage } from "node:async_hooks";
import { getConfig } from "@/config";
import type { ExportableTextRule } from "@/lib/contracts/telemetry";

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
  /** Its words can come from an organization that nobody can name (`withAgentText`). */
  agentText: boolean;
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
const AGENT_TEXT = Symbol.for("ratel.self-telemetry.agent-text");
const NOBODY: SpanSubject = { organizationIds: [], projectIds: [], agentText: false };
/** One store for each module instance, as {@link SUBJECT}. */
const shared = globalThis as { [AGENT_TEXT]?: AsyncLocalStorage<true> };
shared[AGENT_TEXT] ??= new AsyncLocalStorage<true>();
const agentText = shared[AGENT_TEXT];

/**
 * Say whose text a self-telemetry span may hold. The text guard of the exports
 * (`lib/platform/otel/text-guard.ts`) reads it; it is not an attribute, so it is never exported.
 * Every id given counts: where a call and its log context name two organizations, both must be
 * allowed to export text. In an edition with a rule, a span without a subject exports no text.
 */
export function setSpanSubject(span: object, ...sources: readonly SubjectIds[]): void {
  const subject: SpanSubject = {
    organizationIds: idsOf(sources.map((source) => source.organizationId)),
    projectIds: idsOf(sources.map((source) => source.projectId)),
    agentText: agentText.getStore() ?? false,
  };
  (span as { [SUBJECT]?: SpanSubject })[SUBJECT] = subject;
}

/**
 * Run work whose words come from an agent: what the User Agent or a Project Agent calls, and what
 * reads the records that agents keep (threads, cards, memory, routines). A User Agent carries words
 * between the organizations of its user, also of one that the user has left. It can ask a Project
 * Agent, which keeps the words in its own thread, memory or cards and uses them in a later run. No
 * record says where the words are from, so in an edition with a rule a span made inside exports no
 * text, whatever organization it names. In the open-source edition nothing changes.
 */
export function withAgentText<T>(work: () => T): T {
  return agentText.run(true, work);
}

/** The subject of a span; nobody when none was set. */
export function spanSubject(span: object): SpanSubject {
  return (span as { [SUBJECT]?: SpanSubject })[SUBJECT] ?? NOBODY;
}

/** What the decision on a batch of spans reads. */
export type SpanTextSources = {
  /** The edition's rule (`TelemetryPort.organizationsWithExportableText`). */
  rule: ExportableTextRule;
  /** The organization of each project that exists. */
  organizationsOfProjects: (projectIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
};

/**
 * Which of these spans may export their text, under an edition's rule: those about somebody, whose
 * every organization and every project's owner the rule names, and with no agent's words. One
 * question for the whole batch. It rejects when a read fails: the caller then exports no text.
 * The text guard decides with it, and an edition tests its rule with it.
 */
export async function spansWithExportableText<S extends object>(
  spans: readonly S[],
  { rule, organizationsOfProjects }: SpanTextSources,
): Promise<ReadonlySet<S>> {
  const subjects = spans.map(spanSubject);
  const projectIds = idsOf(subjects.flatMap((subject) => subject.projectIds));
  const owners = projectIds.length
    ? await organizationsOfProjects(projectIds)
    : new Map<string, string>();
  const organizationIds = idsOf([
    ...subjects.flatMap((subject) => subject.organizationIds),
    ...owners.values(),
  ]);
  const allowed = organizationIds.length ? await rule(organizationIds) : new Set<string>();
  return new Set(
    spans.filter((span) => {
      const subject = spanSubject(span);
      const about = [...subject.organizationIds, ...subject.projectIds.map((id) => owners.get(id))];
      return (
        !subject.agentText &&
        about.length > 0 &&
        about.every((id) => id !== undefined && allowed.has(id))
      );
    }),
  );
}

function idsOf(values: readonly (string | null | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}
