import { createHash } from "node:crypto";
import type { Attributes, SpanContext } from "@opentelemetry/api";
import { type ExportResult, ExportResultCode } from "@opentelemetry/core";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";
import { spansWithExportableText } from "@/lib/contracts/self-telemetry";
import type { ExportableTextRule } from "@/lib/contracts/telemetry";

/**
 * The one way out for text on Ratel's own spans (model calls, agent runs, MCP tool calls). It sits
 * in front of the exporter of both self-telemetry exports, so a new call site is covered by default.
 *
 * An edition may say which organizations' text may be exported
 * (`TelemetryPort.organizationsWithExportableText`). The open-source edition has no such rule, and
 * every span leaves as it is. With a rule, a span keeps its text only when the rule names every
 * organization and the owner of every project that the span is about (`setSpanSubject`), and no
 * agent wrote its words (`withAgentText`). A span about nobody, an id that is not found, a read that
 * fails and a decision that takes longer than {@link DECISION_DEADLINE_MS}, the load of the edition
 * included, all lose the text: the guard fails closed.
 *
 * What a span without its text keeps is a list of what may stay ({@link METADATA}), not of what must
 * go: an attribute that a later change adds is text until it is listed. What an MCP client says of
 * itself is not trusted: its session id leaves as a hash, and its name only from a known list.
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

const AGENT_NAME = "gen_ai.agent.name";
const MCP_METHOD = "mcp.method.name";
const MCP_SESSION = "mcp.session.id";

/** The product tokens of MCP clients that a span without its text still names. */
const KNOWN_CLIENTS: ReadonlySet<string> = new Set([
  "claude-code",
  "claude-user",
  "claude-desktop",
  "codex",
  "cursor",
  "vscode",
  "node",
  "python-httpx",
  "unknown",
]);
const OTHER_CLIENT = "other";

/** The string attributes that hold a name, an id or a kind. Numbers and booleans hold no text. */
const METADATA: ReadonlySet<string> = new Set([
  "gen_ai.operation.name",
  "gen_ai.provider.name",
  "gen_ai.request.model",
  AGENT_NAME,
  "gen_ai.conversation.id",
  "gen_ai.tool.name",
  "error.type",
  MCP_METHOD,
  "ratel.cloud.organization_id",
  "ratel.cloud.project_id",
]);

/** One short word, as an id or a name is. */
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
      return await withinDeadline(
        decide(spans, this.deps),
        this.deps.deadlineMs ?? DECISION_DEADLINE_MS,
      );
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

async function decide(spans: ReadableSpan[], deps: TextGuardDeps): Promise<ReadableSpan[]> {
  const rule = await deps.loadRule();
  if (!rule) return spans;
  const { organizationsOfProjects } = deps;
  const mayKeepText = await spansWithExportableText(spans, { rule, organizationsOfProjects });
  return spans.map((span) => (mayKeepText.has(span) ? span : withoutText(span)));
}

/** The same span seen without its text; the original is untouched. */
function withoutText(span: ReadableSpan): ReadableSpan {
  return Object.create(span, {
    attributes: { value: metadataOf(span.attributes), enumerable: true },
    events: { value: [], enumerable: true },
    links: { value: [], enumerable: true },
    status: { value: { code: span.status.code }, enumerable: true },
    spanContext: { value: () => withoutTraceState(span.spanContext()) },
  });
}

/** The caller of a request can send any `tracestate`, and a span under the request inherits it. */
function withoutTraceState({ traceState: _traceState, ...context }: SpanContext): SpanContext {
  return context;
}

function metadataOf(attributes: Attributes): Attributes {
  const kept: Attributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value === "number" || typeof value === "boolean") kept[key] = value;
    else if (typeof value === "string" && METADATA.has(key) && IDENTIFIER.test(value))
      kept[key] = value;
  }
  // An MCP client names itself and its session in its own headers.
  const session = attributes[MCP_SESSION];
  if (typeof session === "string") kept[MCP_SESSION] = hashOf(session);
  if (MCP_METHOD in attributes && AGENT_NAME in attributes)
    kept[AGENT_NAME] = knownClient(attributes[AGENT_NAME]);
  return kept;
}

/** The same session gives the same value, so its calls still group. */
function hashOf(value: string): string {
  return `sha256-${createHash("sha256").update(value).digest("hex").slice(0, 32)}`;
}

function knownClient(value: unknown): string {
  const name = String(value).toLowerCase();
  return KNOWN_CLIENTS.has(name) ? name : OTHER_CLIENT;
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
