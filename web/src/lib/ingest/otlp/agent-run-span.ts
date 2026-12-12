import { AGENT_KEYS, firstString } from "./attr-resolve";
import { GEN_AI } from "./constants";
import type { AttrMap } from "./types";

/**
 * Which span is a run, and what the run is called (OpenTelemetry GenAI semantic conventions 0.1.0,
 * `gen-ai-agent-spans.md`). Pure and free of server code: ingest and the views read it.
 *
 * A run is a root span whose operation is `invoke_agent` (the model drives the control flow),
 * `invoke_workflow` (the application does) or any other `invoke_<framework entry point>`, such as
 * `invoke_runner`. A span with `gen_ai.agent.invocation.root = true` is a run wherever it sits: the
 * outermost invocation inside, for example, an HTTP server span. A nested invocation without the
 * mark is part of its parent's run. A bare `chat` root is no run: a project that sends SDK events
 * and OTel spans side by side would count its turns twice.
 */

const INVOKE_PREFIX = "invoke_";

/** As much of a decoded or a stored span as these rules read. */
export interface RunSpanFields {
  name: string;
  parentSpanId: string | null;
  attributes: Readonly<Record<string, unknown>>;
}

/** Whether the span is an agent, workflow or framework run. */
export function isAgentRunSpan(span: Omit<RunSpanFields, "name">): boolean {
  if (span.attributes[GEN_AI.agentInvocationRoot] === true) return true;
  return !span.parentSpanId && isInvokeSpan(span.attributes);
}

/** Whether the span's operation invokes an agent, a workflow or a framework entry point. */
export function isInvokeSpan(
  attributes: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  return operationOf(attributes)?.startsWith(INVOKE_PREFIX) ?? false;
}

/**
 * The run's name: its agent or workflow (`gen_ai.agent.name` and the other agent keys), else the
 * older `gen_ai.workflow.name`, else the span's name without its operation. Null when none names it.
 */
export function agentRunName(span: Omit<RunSpanFields, "parentSpanId">): string | null {
  const named = firstString(span.attributes as AttrMap, [...AGENT_KEYS, GEN_AI.workflowName]);
  if (named) return named;
  const name = span.name.trim();
  const operation = operationOf(span.attributes);
  if (!operation) return name || null;
  if (name === operation) return null;
  return (name.startsWith(`${operation} `) ? name.slice(operation.length).trim() : name) || null;
}

function operationOf(
  attributes: Readonly<Record<string, unknown>> | null | undefined,
): string | undefined {
  const operation = attributes?.[GEN_AI.operationName];
  return typeof operation === "string" ? operation : undefined;
}
