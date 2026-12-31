import type { MissingParent } from "@/lib/synthesis/traces/top-span";

/** The prompt that a person gives to their coding agent when a run's parent span was not received. */
export function missingParentPrompt(traceId: string, missing: MissingParent): string {
  return `Ratel receives the spans of this agent, but not the span above them.
Parent span ID: ${missing.spanId}. Trace ID: ${traceId}. First received span: ${missing.firstSpanName}.

Find out why and fix the export. Do not change what the agent does.

1. Find where the OpenTelemetry provider is created and which span processors it has. List the versions of @ratel-ai/sdk and ai.
2. If the first received span starts with "ai." and the project uses RatelSpanProcessor, update @ratel-ai/sdk to the latest version.
3. If the missing parent is the HTTP request span, RatelSpanProcessor does not send it by default. Extend its spanFilter: keep ratelSignalFilter(span), and also accept a SpanKind.SERVER span that has no parent or a remote parent. First check its attributes, such as the URL, for personal data and tell me what it would send.
4. On a serverless host, call forceFlush() on the tracer provider after the request span ends and before the function is frozen. Use the host's hook for work after the response. For a streamed response, flush after the stream ends.
5. If spans are created by hand, make sure each one calls end(), also when the code throws.
6. Run one request and check that the parent span arrives. Show me the span names, their parent IDs and the diff.`;
}
