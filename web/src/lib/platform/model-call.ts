import {
  type Attributes,
  type Span,
  SpanKind,
  SpanStatusCode,
  type Tracer,
  trace,
} from "@opentelemetry/api";
import { composition } from "@/lib/composition/ports";
import {
  isSelfTelemetryProject,
  MODEL_CALL_TRACER,
  type SubjectIds,
  setSpanSubject,
} from "@/lib/contracts/self-telemetry";
import type {
  ModelCallMeta,
  ModelCallRecord,
  ModelCallUsage,
  ModelProvider,
} from "@/lib/contracts/telemetry";
import { agentRunParent } from "@/lib/platform/agent-run";
import { anthropicBackend } from "@/lib/platform/anthropic-backend";
import { ModelNotEnabledError } from "@/lib/platform/anthropic-errors";
import { currentLogContext } from "@/lib/platform/logger";
import { contentAttributes, type ModelCallContent } from "@/lib/platform/model-call-content";
import { reportServerException } from "@/lib/platform/telemetry";

/**
 * The model-call seam: where a module says "a model was called" (or refused, or skipped for want
 * of a key), with what it cost in tokens and time. Owned (ADR-0004): upstream's module of the same
 * names writes a spend line per call and prices it; here the open-source edition writes nothing,
 * so a tracked call only runs. An edition that tracks spend takes each record through the
 * telemetry port (`recordModelCall` in `lib/contracts/telemetry.ts`) and writes and prices the
 * line itself; `setModelCallSink` is the unpriced line, for tests and for a deployment's own use. The fields carry ids, a model name, numbers
 * and an outcome; never a prompt or an answer: only the error's class name, or
 * `model_not_enabled` for a Claude model this AWS account may not call on Bedrock yet. That
 * failure also goes to the exception reporter, once per call, with the feature, model and Bedrock
 * profile.
 *
 * `backend` says which endpoint served the call: `bedrock` for a Claude call on Bedrock, else `api`
 * (the provider's own API). A Claude call for an organization names the backend its client called
 * (`servingBackend`, from the provider routing, ADR-0034), because two organizations in one process
 * can be served by different ones. A call that names none was served by the deployment's
 * `ANTHROPIC_BACKEND`, read here. An edition that prices the line adds the EU premium for a
 * Bedrock call.
 *
 * A call Ratel pays for is also a `gen_ai.*` span for Ratel's own project (ratel-cloud #410), as
 * upstream makes it; the span is exported only where the self-telemetry export is configured
 * (`lib/platform/otel/ratel-export.ts`).
 */

export type {
  ModelCallMeta,
  ModelCallOutcome,
  ModelCallPayer,
  ModelCallRecord,
  ModelCallUsage,
  ModelProvider,
} from "@/lib/contracts/telemetry";

export interface ModelCallSink {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

let sink: ModelCallSink | null = null;

/** Install where the lines go (an edition, or a test); returns a restore function. */
export function setModelCallSink(next: ModelCallSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

function tokens(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.trunc(value))
    : null;
}

function errorType(error: unknown): string | undefined {
  if (error === undefined || error === null) return undefined;
  if (error instanceof ModelNotEnabledError) return error.errorType;
  if (error instanceof Error) return error.constructor?.name || error.name || "Error";
  return typeof error;
}

/** The endpoint that served the call, as the call names it, else the deployment's: only Claude calls can go to Bedrock. */
function backendOf(meta: Pick<ModelCallMeta, "provider" | "backend">): string {
  if (meta.backend) return meta.backend;
  return meta.provider === "anthropic" ? anthropicBackend() : "api";
}

/** Hears every call's outcome, its error included (the console's model status, ADR-0018 §13). */
export type ModelCallListener = (record: ModelCallRecord) => void;

const listeners = new Set<ModelCallListener>();

/** Listen to every recorded call; returns a function that stops listening. */
export function onModelCall(listener: ModelCallListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function tell(record: ModelCallRecord): void {
  for (const listener of listeners) {
    try {
      listener(record);
    } catch {
      // A listener's failure is not the call's failure.
    }
  }
}

/**
 * Report one model call. An edition that accounts for spend takes the raw record with the log
 * context (`TelemetryPort.recordModelCall`) and writes its own line; otherwise one `model_call`
 * line goes to the sink, when one is set. Never throws: reporting must not break the call it
 * describes.
 */
export function recordModelCall(record: ModelCallRecord): void {
  tell(record);
  try {
    const recorder = composition.telemetry.recordModelCall;
    if (recorder) {
      recorder.call(composition.telemetry, record, currentLogContext());
      return;
    }
  } catch {
    // A reporting failure is not the call's failure.
    return;
  }
  const out = sink;
  if (!out) return;
  try {
    const context = currentLogContext();
    const cached = tokens(record.cachedTokens);
    const written = tokens(record.cacheWriteTokens);
    const type = record.outcome === "error" ? errorType(record.error) : undefined;
    out.info(
      {
        provider: record.provider,
        model: record.model,
        feature: record.feature,
        payer: record.payer,
        organization_id: record.organizationId ?? context.org_id ?? null,
        project_id: record.projectId ?? context.project_id ?? null,
        input_tokens: tokens(record.inputTokens),
        output_tokens: tokens(record.outputTokens),
        ...(cached !== null ? { cached_tokens: cached } : {}),
        ...(written !== null ? { cache_write_tokens: written } : {}),
        duration_ms: Math.max(0, Math.round(record.durationMs)),
        outcome: record.outcome,
        backend: backendOf(record),
        ...(record.calls !== undefined ? { calls: Math.max(1, Math.trunc(record.calls)) } : {}),
        ...(type ? { error_type: type } : {}),
      },
      "model_call",
    );
  } catch {
    // A reporting failure is not the call's failure.
  }
}

/**
 * Make `call`, report it, and hand back exactly what it returned or threw.
 * `usageOf` reads the tokens off a successful answer; a failed call reports no
 * tokens (the providers don't bill a failed request).
 */
export async function trackModelCall<T>(
  meta: ModelCallMeta & { content?: ModelCallContent<NoInfer<T>> },
  call: () => Promise<T>,
  usageOf: (result: T) => ModelCallUsage = () => ({}),
  now: () => number = Date.now,
): Promise<T> {
  const { content, ...lineMeta } = meta;
  const startedAt = now();
  const span = startModelCallSpan(lineMeta);
  let result: T;
  try {
    result = await call();
  } catch (error) {
    if (content) addContent(span, content);
    endModelCallSpan(span, {}, error);
    recordModelCall({ ...lineMeta, outcome: "error", durationMs: now() - startedAt, error });
    if (error instanceof ModelNotEnabledError) reportNotEnabled(lineMeta, error);
    throw error;
  }
  let usage: ModelCallUsage = {};
  try {
    usage = usageOf(result);
  } catch {
    // An answer without readable usage is still an answer.
  }
  if (content) addContent(span, content, result);
  endModelCallSpan(span, usage);
  recordModelCall({ ...lineMeta, ...usage, outcome: "ok", durationMs: now() - startedAt });
  return result;
}

/**
 * `recordModelCall` for a call that was made but not wrapped in
 * `trackModelCall` (the Jev judge times its own retries): the line, and the
 * span from `startedAt` to now.
 */
export function recordTracedModelCall(record: ModelCallRecord, startedAt: number): void {
  recordModelCall(record);
  const span = startModelCallSpan(record, startedAt);
  endModelCallSpan(
    span,
    record,
    record.outcome === "error" ? (record.error ?? new Error("model call failed")) : undefined,
  );
}

export type ModelCallExceptionReporter = (
  error: unknown,
  distinctId: string,
  properties: Record<string, unknown>,
) => void;

let exceptionReporter: ModelCallExceptionReporter = reportServerException;

/** Swap where a not-enabled model's exception goes (tests); returns a restore function. */
export function setModelCallExceptionReporter(next: ModelCallExceptionReporter): () => void {
  const previous = exceptionReporter;
  exceptionReporter = next;
  return () => {
    exceptionReporter = previous;
  };
}

/**
 * A Claude model this AWS account may not call on Bedrock yet, as one reported
 * exception per call: someone must accept its Marketplace agreement. Never throws.
 */
function reportNotEnabled(meta: ModelCallMeta, error: ModelNotEnabledError): void {
  try {
    const projectId = meta.projectId ?? currentLogContext().project_id ?? null;
    exceptionReporter(error, projectId ? `project:${projectId}` : "system:model-call", {
      operation: "model_call",
      feature: meta.feature,
      model: error.model,
      bedrock_profile: error.bedrockProfile,
      backend: backendOf(meta),
      ...(projectId ? { project_id: projectId } : {}),
    });
  } catch {
    // A reporting failure is not the call's failure.
  }
}

/*
 * The same call as a `gen_ai.*` span, for Ratel's own project
 * (lib/platform/otel/ratel-export.ts picks these spans out by their tracer). Only calls
 * Ratel pays for: a customer's traffic is theirs, not an agent of ours. Like the log line, the
 * span carries no error message or customer id: the model, the feature as the agent's name,
 * tokens, timing and the error's class name, and the prompt and answer the call site offers
 * (below).
 *
 * The span is not made active, so the provider's HTTP span keeps its parent and the traces the
 * self-telemetry exporter receives keep their shape. With no tracer provider registered (local
 * development, tests) the API hands out no-op spans.
 */

let tracerOverride: Tracer | null = null;

/** Swap the tracer model-call spans come from (tests); returns a restore function. */
export function setModelCallTracer(next: Tracer | null): () => void {
  const previous = tracerOverride;
  tracerOverride = next;
  return () => {
    tracerOverride = previous;
  };
}

/*
 * Content (RC-721): a call site may offer its prompt and answer with
 * `content` (`anthropicContent(request)`). They ride the span of every
 * Ratel-paid call, capped per attribute (lib/platform/model-call-content.ts).
 * The span also knows, in this process only, whose text it holds (the ids of
 * the call and of its log context): an edition may keep the text of some
 * organizations out of the export (lib/platform/otel/text-guard.ts).
 */

function addContent<T>(
  span: Span | undefined,
  content: ModelCallContent<T>,
  ...answer: [] | [T]
): void {
  if (!span) return;
  try {
    span.setAttributes(contentAttributes(content, ...answer));
  } catch {
    // A tracing failure is not the call's failure.
  }
}

/**
 * Owned: the core's own calls are chat completions. Upstream also names its hosted embedding
 * provider here; that call is the edition's, and its copy of this module names it.
 */
function operationOf(_provider: ModelProvider): "chat" | "embeddings" {
  return "chat";
}

/** `startTime`: when the call began, for a call traced after the fact. Inside an agent run, the run's root is its parent. */
function startModelCallSpan(meta: ModelCallMeta, startTime?: number): Span | undefined {
  try {
    if (meta.payer !== "ratel") return undefined;
    const context = currentLogContext();
    const projectId = meta.projectId ?? context.project_id ?? null;
    if (isSelfTelemetryProject(projectId)) return undefined;
    const subject: SubjectIds[] = [
      meta,
      { organizationId: context.org_id, projectId: context.project_id },
    ];
    const operation = operationOf(meta.provider);
    const tracer = tracerOverride ?? trace.getTracer(MODEL_CALL_TRACER);
    const span = tracer.startSpan(
      `${operation} ${meta.model}`,
      {
        kind: SpanKind.CLIENT,
        ...(startTime !== undefined ? { startTime } : {}),
        attributes: {
          "gen_ai.operation.name": operation,
          "gen_ai.provider.name": meta.provider,
          "gen_ai.request.model": meta.model,
          "gen_ai.agent.name": meta.feature,
        },
      },
      agentRunParent(tracer, subject),
    );
    setSpanSubject(span, ...subject);
    return span;
  } catch {
    // A tracing failure is not the call's failure.
    return undefined;
  }
}

function endModelCallSpan(span: Span | undefined, usage: ModelCallUsage, error?: unknown): void {
  if (!span) return;
  try {
    const attributes: Attributes = {};
    const input = tokens(usage.inputTokens);
    const output = tokens(usage.outputTokens);
    const cacheRead = tokens(usage.cachedTokens);
    const cacheWrite = tokens(usage.cacheWriteTokens);
    if (input !== null) attributes["gen_ai.usage.input_tokens"] = input;
    if (output !== null) attributes["gen_ai.usage.output_tokens"] = output;
    if (cacheRead !== null) attributes["gen_ai.usage.cache_read.input_tokens"] = cacheRead;
    if (cacheWrite !== null) attributes["gen_ai.usage.cache_creation.input_tokens"] = cacheWrite;
    if (error !== undefined) {
      attributes["error.type"] = errorType(error) ?? "Error";
      span.setStatus({ code: SpanStatusCode.ERROR });
    }
    span.setAttributes(attributes);
    span.end();
  } catch {
    // A tracing failure is not the call's failure.
  }
}

/** Usage off an Anthropic Messages API answer. */
export function anthropicUsage(message: {
  usage?: {
    input_tokens?: number | null;
    output_tokens?: number | null;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
  } | null;
}): ModelCallUsage {
  const usage = message.usage;
  if (!usage) return {};
  // Anthropic counts cache reads and writes apart from `input_tokens`; costFor
  // treats them as subsets of input, so the input here is all three.
  const cached = usage.cache_read_input_tokens ?? 0;
  const written = usage.cache_creation_input_tokens ?? 0;
  return {
    inputTokens: (usage.input_tokens ?? 0) + cached + written,
    outputTokens: usage.output_tokens ?? 0,
    cachedTokens: cached,
    cacheWriteTokens: written,
  };
}
