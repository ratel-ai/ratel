ALTER TABLE "otel_trace_summaries" ADD COLUMN "tool_calls" integer;--> statement-breakpoint
ALTER TABLE "otel_trace_summaries" ADD COLUMN "llm_calls" integer;--> statement-breakpoint
ALTER TABLE "otel_trace_summaries" ADD COLUMN "first_input_tokens" integer;--> statement-breakpoint
ALTER TABLE "otel_trace_summaries" ADD COLUMN "idle_ms" double precision;--> statement-breakpoint
ALTER TABLE "otel_trace_summaries" ADD COLUMN "max_gap_ms" double precision;