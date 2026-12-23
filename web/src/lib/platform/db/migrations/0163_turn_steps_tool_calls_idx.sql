-- The Fixes page counts the tools of each topic's turns over 30 days. Without this index the read
-- takes whole rows of trace_turn_steps from disk, and passes its timeout on a large table. The index
-- holds the three columns the read needs, for tool calls only.
-- A plain CREATE INDEX blocks writes to the table while it builds. On a large database, build it on
-- production before the deploy, outside a transaction (psql autocommit):
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "trace_turn_steps_tool_calls_idx" ON "trace_turn_steps" USING btree ("project_id","turn_id","target_id") WHERE "trace_turn_steps"."kind" = 'invoke' and "trace_turn_steps"."target_type" = 'tool' and "trace_turn_steps"."target_id" is not null;
-- The statement below is then a no-op. If a build fails, it leaves an invalid index: drop it
-- (DROP INDEX CONCURRENTLY), then run it again. The read is fast only on pages that vacuum has
-- marked all-visible, so run VACUUM (ANALYZE) "trace_turn_steps" after the build.
CREATE INDEX IF NOT EXISTS "trace_turn_steps_tool_calls_idx" ON "trace_turn_steps" USING btree ("project_id","turn_id","target_id") WHERE "trace_turn_steps"."kind" = 'invoke' and "trace_turn_steps"."target_type" = 'tool' and "trace_turn_steps"."target_id" is not null;