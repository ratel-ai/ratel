-- RAT-2130: otel_trace_summaries.run_failed, the shared failed-run rule (root span failed, or the
-- last model call failed) per trace, filled by the summary sweep. The Sessions status reads it on
-- a session's last run. Rows written before 0126 have no value: readers fall back to root_error.
ALTER TABLE "otel_trace_summaries" ADD COLUMN "run_failed" boolean;
