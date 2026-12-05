-- 项目文档版本历史（HELE-49）：用户可见的「版本」= 文件身份 → 修订 的指针集合。
-- 内容仍由 source_versions 承载，这里只存标签与指针，零内容复制。
CREATE TABLE project_snapshots (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name varchar(50),
    kind varchar(16) NOT NULL,
    reason varchar(32) NOT NULL DEFAULT '',
    note varchar(200),
    file_count integer NOT NULL DEFAULT 0 CHECK (file_count >= 0),
    total_bytes bigint NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_project_snapshots_id_project UNIQUE (id, project_id),
    -- 手动版本重名拒绝；自动版本 name 为 NULL，PG/MySQL 唯一键都允许多个 NULL。
    CONSTRAINT uq_project_snapshots_name UNIQUE (project_id, name)
);
CREATE INDEX ix_project_snapshots_project_created ON project_snapshots(project_id, created_at);

CREATE TABLE project_snapshot_files (
    id uuid PRIMARY KEY,
    snapshot_id uuid NOT NULL,
    project_id uuid NOT NULL,
    source_id uuid NOT NULL,
    source_version_id uuid NOT NULL,
    file_path varchar(500) NOT NULL,
    content_type varchar(100),
    size_bytes bigint NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
    CONSTRAINT uq_project_snapshot_files_snapshot_source UNIQUE (snapshot_id, source_id),
    CONSTRAINT uq_project_snapshot_files_snapshot_path UNIQUE (snapshot_id, file_path),
    CONSTRAINT fk_psf_snapshot FOREIGN KEY (snapshot_id, project_id)
        REFERENCES project_snapshots(id, project_id) ON DELETE CASCADE,
    -- 文件身份与快照同项目；被任意版本引用的来源不得删除。
    CONSTRAINT fk_psf_source FOREIGN KEY (source_id, project_id)
        REFERENCES project_sources(id, project_id) ON DELETE RESTRICT,
    CONSTRAINT fk_psf_version FOREIGN KEY (source_version_id)
        REFERENCES source_versions(id) ON DELETE RESTRICT
);
CREATE INDEX ix_project_snapshot_files_version ON project_snapshot_files(source_version_id);

-- GC 判断对象是否仍被任何修订引用时按 s3_key 反查。
CREATE INDEX ix_source_versions_s3_key ON source_versions(s3_key);
