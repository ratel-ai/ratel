-- A skip index on the row id of spans and logs (RTL-2227). The id is not in their sorting key, so
-- the cleanup of moved rows (`deleteMovedClickHouseRows`) read every row of a project to find a
-- few ids. With the index it reads only the granules that can hold them. The false-positive
-- rate is low because one lookup holds up to 1,000 ids: at 0.01 nearly every granule matched one
-- (1 - 0.99^1000), at 0.0001 about one in ten does. The index costs about 2.3 bytes a row.
-- Additive and safe to run again: ADD INDEX IF NOT EXISTS changes only the table's metadata, and
-- new parts get the index as they are written. MATERIALIZE INDEX builds it for the parts already
-- stored as a background mutation: the statement returns at once and writes go on meanwhile.
ALTER TABLE spans {on_cluster} ADD INDEX IF NOT EXISTS id_bloom_filter id TYPE bloom_filter(0.0001) GRANULARITY 1;
ALTER TABLE spans {on_cluster} MATERIALIZE INDEX id_bloom_filter;
ALTER TABLE logs {on_cluster} ADD INDEX IF NOT EXISTS id_bloom_filter id TYPE bloom_filter(0.0001) GRANULARITY 1;
ALTER TABLE logs {on_cluster} MATERIALIZE INDEX id_bloom_filter;
