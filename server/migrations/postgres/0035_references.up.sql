-- 结构化参考文献聚合根（HELE-119 竖切 1，PostgreSQL 方言）。
-- identity_hash 只用于查重候选，不设唯一约束；cite_key 在活跃行内唯一。

CREATE TABLE project_references (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    cite_key varchar(64) NOT NULL,
    entry_type varchar(32) NOT NULL DEFAULT 'article',
    title varchar(500) NOT NULL,
    title_norm varchar(500) NOT NULL,
    identity_hash varchar(96) NOT NULL,
    authors_json jsonb NOT NULL,
    year integer,
    venue varchar(300) NOT NULL DEFAULT '',
    doi varchar(128),
    arxiv_id varchar(64),
    abstract text,
    fields_json jsonb NOT NULL,
    raw_bibtex text,
    bib_path varchar(500) NOT NULL DEFAULT '',
    bib_sync_hash varchar(96) NOT NULL DEFAULT '',
    sync_hash varchar(96) NOT NULL,
    linked_source_id uuid REFERENCES project_sources(id) ON DELETE SET NULL,
    import_origin varchar(16) NOT NULL,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    deleted_seq bigint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX uq_project_references_cite ON project_references (project_id, cite_key, deleted_seq);
CREATE INDEX ix_project_references_identity ON project_references (project_id, identity_hash);
CREATE INDEX ix_project_references_doi ON project_references (project_id, doi);
CREATE INDEX ix_project_references_arxiv ON project_references (project_id, arxiv_id);
CREATE INDEX ix_project_references_source ON project_references (project_id, linked_source_id);
CREATE INDEX idx_project_references_deleted_at ON project_references (deleted_at);

-- 证据链：命中的来源片段与引用键；旧行保持 NULL，不伪造。
ALTER TABLE agent_evidence ADD COLUMN source_segment_id uuid;
ALTER TABLE agent_evidence ADD COLUMN cite_key varchar(64);
