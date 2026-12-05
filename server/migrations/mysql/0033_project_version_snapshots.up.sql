-- 项目文档版本历史（HELE-49）：用户可见的「版本」= 文件身份 → 修订 的指针集合。
-- 内容仍由 source_versions 承载，这里只存标签与指针，零内容复制。
CREATE TABLE `project_snapshots` (
  `id` char(32) NOT NULL,
  `project_id` char(32) NOT NULL,
  `name` varchar(50) DEFAULT NULL,
  `kind` varchar(16) NOT NULL,
  `reason` varchar(32) NOT NULL DEFAULT '',
  `note` varchar(200) DEFAULT NULL,
  `file_count` int NOT NULL DEFAULT 0,
  `total_bytes` bigint NOT NULL DEFAULT 0,
  `created_by` char(32) DEFAULT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_snapshots_id_project` (`id`,`project_id`),
  -- 手动版本重名拒绝；自动版本 name 为 NULL，MySQL/PG 唯一键都允许多个 NULL。
  UNIQUE KEY `uq_project_snapshots_name` (`project_id`,`name`),
  KEY `ix_project_snapshots_project_created` (`project_id`,`created_at`),
  CONSTRAINT `ck_project_snapshots_file_count` CHECK (`file_count` >= 0),
  CONSTRAINT `ck_project_snapshots_total_bytes` CHECK (`total_bytes` >= 0),
  CONSTRAINT `fk_project_snapshots_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_project_snapshots_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `project_snapshot_files` (
  `id` char(32) NOT NULL,
  `snapshot_id` char(32) NOT NULL,
  `project_id` char(32) NOT NULL,
  `source_id` char(32) NOT NULL,
  `source_version_id` char(32) NOT NULL,
  `file_path` varchar(500) NOT NULL,
  `content_type` varchar(100) DEFAULT NULL,
  `size_bytes` bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_snapshot_files_snapshot_source` (`snapshot_id`,`source_id`),
  UNIQUE KEY `uq_project_snapshot_files_snapshot_path` (`snapshot_id`,`file_path`),
  KEY `ix_project_snapshot_files_version` (`source_version_id`),
  CONSTRAINT `ck_project_snapshot_files_size` CHECK (`size_bytes` >= 0),
  CONSTRAINT `fk_psf_snapshot` FOREIGN KEY (`snapshot_id`,`project_id`) REFERENCES `project_snapshots` (`id`,`project_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_psf_source` FOREIGN KEY (`source_id`,`project_id`) REFERENCES `project_sources` (`id`,`project_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_psf_version` FOREIGN KEY (`source_version_id`) REFERENCES `source_versions` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- GC 判断对象是否仍被任何修订引用时按 s3_key 反查。
ALTER TABLE `source_versions` ADD KEY `ix_source_versions_s3_key` (`s3_key`);
