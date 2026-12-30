-- RTL-2699: what the judge read of the run for this score: 'reply' (its input and output) or
-- 'tool_calls' (its tool calls too). '' for a scorer that is no judge, and for each score from before
-- this column, which read only the reply. Scores of one reading are never compared with scores of
-- the other. Additive and safe to run again: only the metadata of the table changes.
ALTER TABLE scores {on_cluster} ADD COLUMN IF NOT EXISTS judge_reads LowCardinality(String) DEFAULT '' AFTER confidence;
