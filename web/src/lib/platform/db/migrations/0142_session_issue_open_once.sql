-- One open investigation per issue and one open sweep per project, and the proposals of a sweep
-- read by its id. The three tables come from 0141 and are small, but the build still scans them
-- under the lock the migration transaction holds. To avoid the block on a large database, run these
-- on production before the deploy, outside a transaction (psql autocommit):
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "session_issue_investigations_open_idx" ON "session_issue_investigations" USING btree ("project_id","issue_kind","subject_key") WHERE "session_issue_investigations"."status" = 'open';
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "session_issue_proposals_sweep_idx" ON "session_issue_proposals" USING btree ("sweep_id");
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "session_issue_sweeps_open_idx" ON "session_issue_sweeps" USING btree ("project_id") WHERE "session_issue_sweeps"."status" = 'open';
CREATE UNIQUE INDEX IF NOT EXISTS "session_issue_investigations_open_idx" ON "session_issue_investigations" USING btree ("project_id","issue_kind","subject_key") WHERE "session_issue_investigations"."status" = 'open';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_issue_proposals_sweep_idx" ON "session_issue_proposals" USING btree ("sweep_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "session_issue_sweeps_open_idx" ON "session_issue_sweeps" USING btree ("project_id") WHERE "session_issue_sweeps"."status" = 'open';