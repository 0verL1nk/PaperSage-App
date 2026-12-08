ALTER TABLE agent_evidence DROP COLUMN IF EXISTS cite_key;
ALTER TABLE agent_evidence DROP COLUMN IF EXISTS source_segment_id;
DROP TABLE IF EXISTS project_references;
