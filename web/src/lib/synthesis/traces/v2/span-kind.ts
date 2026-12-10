/**
 * The plain step names of a span, for the trace views. The classifier lives in the ingest layer
 * (`lib/ingest/otlp/step-kind.ts`), so the flows reading (`readings/trace-signals/flows`) names a
 * step the same way the Traces view does.
 */
export * from "@/lib/ingest/otlp/step-kind";
