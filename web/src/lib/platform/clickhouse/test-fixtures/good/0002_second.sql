CREATE TABLE IF NOT EXISTS second {on_cluster} (id String) ENGINE = MergeTree() ORDER BY id;
ALTER TABLE second {on_cluster} ADD COLUMN IF NOT EXISTS note String;
