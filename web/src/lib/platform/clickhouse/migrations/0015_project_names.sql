-- The names of the projects and their organizations, for the people who run the deployment: the
-- telemetry tables hold only the project id. Written once an hour from Postgres
-- (`project-names.ts`). Not in the grants of RQL: it names every organization of the deployment.
CREATE TABLE IF NOT EXISTS project_names {on_cluster} (
  project_id String,
  project_name String,
  project_slug String,
  organization_id String,
  organization_name String,
  is_demo Bool,
  updated_at DateTime64(6, 'UTC'),
  version UInt64,
  is_deleted UInt8 DEFAULT 0
) ENGINE = ReplacingMergeTree(version, is_deleted)
ORDER BY project_id;
