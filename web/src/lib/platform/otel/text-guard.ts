import type { Attributes } from "@opentelemetry/api";
import { type ExportResult, ExportResultCode } from "@opentelemetry/core";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";
import { spanSubject } from "@/lib/contracts/self-telemetry";
import type { ExportableTextRule } from "@/lib/contracts/telemetry";

/**
 * The one way out for text on Ratel's own spans (model calls, agent runs, MCP tool calls). It sits
 * in front of the exporter of both self-telemetry exports, so a new call site is covered by default.
 *
 * An edition may say which organizations' text may be exported
 * (`TelemetryPort.organizationsWithExportableText`). The open-source edition has no such rule, and
 * every span leaves as it is. With a rule, a span keeps its text only when the rule names every
 * organization and the owner of every project that the span is about (`setSpanSubject`). A span
 * about nobody, an id that is not found, a read that fails and a rule that takes longer than
 * {@link DECISION_DEADLINE_MS} all lose the text: the guard fails closed.
 *
 * What a span without its text keeps is a list of what may stay ({@link METADATA}), not of what must
 * go: an attribute that a later change adds is text until it is listed.
 *
 * It runs in the batch exporter, after the call that the span describes, so it never delays or
 * fails that call. It asks once per batch and keeps no answer, so a new region counts at once.
 */

export interface TextGuardDeps {
  /** The edition's rule, or undefined when it has none. */
  loadRule: () => Promise<ExportableTextRule | undefined>;
  /** The organization of each project that exists. */
  organizationsOfProjects: (projectIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  /** Hears why a whole batch lost its text. */
  warn: (error: unknown) => void | Promise<void>;
  deadlineMs?: number;
}

/** Shorter than the batch processor's export timeout, so the spans still leave without their text. */
export const DECISION_DEADLINE_MS = 2_000;

/** The string attributes that hold a name, an id or a kind. Numbers and booleans hold no text. */
const METADATA: ReadonlySet<string> = new Set([
  "gen_ai.operation.name",
  "gen_ai.provider.name",
  "gen_ai.request.model",
  "gen_ai.agent.name",
  "gen_ai.conversation.id",
  "gen_ai.tool.name",
  "error.type",
  "mcp.method.name",
  "mcp.session.id",
  "ratel.cloud.organization_id",
  "ratel.cloud.project_id",
]);

/** One short word, as an id or a name is: some come from a client's headers. */
const IDENTIFIER = /^\S{1,200}$/;

/** Loaded at the first export: this module loads before the OpenTelemetry patches of `pg`. */
const defaultDeps: TextGuardDeps = {
  loadRule: async () => {
    const { composition } = await import("@/lib/composition/ports");
    const { telemetry } = composition;
    return telemetry.organizationsWithExportableText?.bind(telemetry);
  },
  organizationsOfProjects: async (projectIds) => {
    const { organizationsOfProjects } = await import("@/lib/platform/projects/queries");
    return organizationsOfProjects(projectIds);
  },
  warn: async (error) => {
    const { getLogger } = await import("@/lib/platform/logger");
    getLogger("self-telemetry").warn(
      { error_type: error instanceof Error ? error.name : typeof error },
      "self-telemetry text left out: the export rule could not be read",
    );
  },
};

export class TextGuardExporter implements SpanExporter {
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly inner: SpanExporter,
    private readonly deps: TextGuardDeps = defaultDeps,
  ) {}

  export(spans: ReadableSpan[], resultCallback: (result: ExportResult) => void): void {
    const run = this.guarded(spans).then((safe) => {
      try {
        this.inner.export(safe, resultCallback);
      } catch (error) {
        resultCallback({ code: ExportResultCode.FAILED, error: error as Error });
      }
    });
    this.pending.add(run);
    const done = () => void this.pending.delete(run);
    run.then(done, done);
  }

  async forceFlush(): Promise<void> {
    await Promise.allSettled(this.pending);
    await this.inner.forceFlush?.();
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled(this.pending);
    await this.inner.shutdown();
  }

  /** The spans that may leave. Never rejects. */
  private async guarded(spans: ReadableSpan[]): Promise<ReadableSpan[]> {
    try {
      const rule = await this.deps.loadRule();
      if (!rule) return spans;
      const mayKeepText = await withinDeadline(
        decide(spans, rule, this.deps),
        this.deps.deadlineMs ?? DECISION_DEADLINE_MS,
      );
      return spans.map((span) => (mayKeepText(span) ? span : withoutText(span)));
    } catch (error) {
      this.warn(error);
      return spans.map(withoutText);
    }
  }

  private warn(error: unknown): void {
    Promise.resolve()
      .then(() => this.deps.warn(error))
      .catch(() => {
        // A log line that fails does not stop the export.
      });
  }
}

/** Ask the rule once for everybody the batch is about. */
async function decide(
  spans: readonly ReadableSpan[],
  rule: ExportableTextRule,
  deps: TextGuardDeps,
): Promise<(span: ReadableSpan) => boolean> {
  const subjects = spans.map(spanSubject);
  const projectIds = distinct(subjects.flatMap((subject) => subject.projectIds));
  const owners = projectIds.length
    ? await deps.organizationsOfProjects(projectIds)
    : new Map<string, string>();
  const organizationIds = distinct([
    ...subjects.flatMap((subject) => subject.organizationIds),
    ...owners.values(),
  ]);
  const allowed = organizationIds.length ? await rule(organizationIds) : new Set<string>();
  return (span) => {
    const { organizationIds: named, projectIds: projects } = spanSubject(span);
    const about = [...named, ...projects.map((id) => owners.get(id))];
    return about.length > 0 && about.every((id) => id !== undefined && allowed.has(id));
  };
}

/** The same span seen without its text; the original is untouched. */
function withoutText(span: ReadableSpan): ReadableSpan {
  return Object.create(span, {
    attributes: { value: metadataOf(span.attributes), enumerable: true },
    events: { value: [], enumerable: true },
    links: { value: [], enumerable: true },
    status: { value: { code: span.status.code }, enumerable: true },
  });
}

function metadataOf(attributes: Attributes): Attributes {
  return Object.fromEntries(
    Object.entries(attributes).filter(
      ([key, value]) =>
        typeof value === "number" ||
        typeof value === "boolean" ||
        (typeof value === "string" && METADATA.has(key) && IDENTIFIER.test(value)),
    ),
  );
}

async function withinDeadline<T>(work: Promise<T>, deadlineMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DOMException("no answer", "TimeoutError")), deadlineMs);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function distinct(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}
