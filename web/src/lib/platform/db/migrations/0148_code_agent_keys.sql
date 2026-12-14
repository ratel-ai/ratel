-- One app folder can hold many code agents: each agent key of the traces that the code sets as a
-- string is its own code agent (`agent_key`), and an agent found by its folder keeps the key ''.
-- code_agents holds a few rows per project, so the index builds at once. On a large database, run
-- after the ADD COLUMN, outside a transaction (psql autocommit):
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "code_agents_folder_key_idx" ON "code_agents" USING btree ("project_id","repository_id","language","folder","agent_key");
-- If a build fails, it leaves an invalid index: drop it (DROP INDEX CONCURRENTLY), then run it again.
-- Forward only: code before 0148 writes ON CONFLICT on the old index. To roll back the code, first
-- delete the keyed rows (DELETE FROM code_agents WHERE agent_key <> ''), then
-- CREATE UNIQUE INDEX "code_agents_folder_idx" ON "code_agents" ("project_id","repository_id","language","folder").
ALTER TABLE "code_agents" ADD COLUMN IF NOT EXISTS "agent_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "code_agents_folder_key_idx" ON "code_agents" USING btree ("project_id","repository_id","language","folder","agent_key");--> statement-breakpoint
DROP INDEX IF EXISTS "code_agents_folder_idx";
