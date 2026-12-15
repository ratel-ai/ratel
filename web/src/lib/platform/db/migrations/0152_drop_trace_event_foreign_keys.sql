ALTER TABLE "intent_cluster_assignments" DROP CONSTRAINT IF EXISTS "intent_cluster_assignments_trace_event_id_trace_events_id_fk";
--> statement-breakpoint
ALTER TABLE "query_intent_occurrences" DROP CONSTRAINT IF EXISTS "query_intent_occurrences_trace_event_id_trace_events_id_fk";
