-- project_snapshot_files 表结构（MySQL/TiDB 方言，真相源）
-- 一份版本里每个文件身份一行；引用不可变修订，绝不复制正文。

CREATE TABLE `project_snapshot_files` (
  `id` char(32) NOT NULL,
  `snapshot_id` char(32) NOT NULL,
  `project_id` char(32) NOT NULL,
  `source_id` char(32) NOT NULL,
  `source_version_id` char(32) NOT NULL,
  `file_path` varchar(500) NOT NULL,
  `content_type` varchar(100) DEFAULT NULL,
  `size_bytes` bigint NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_snapshot_files_snapshot_source` (`snapshot_id`,`source_id`),
  UNIQUE KEY `uq_project_snapshot_files_snapshot_path` (`snapshot_id`,`file_path`),
  KEY `ix_project_snapshot_files_version` (`source_version_id`),
  CONSTRAINT `ck_project_snapshot_files_size` CHECK (`size_bytes` >= 0),
  CONSTRAINT `fk_psf_snapshot` FOREIGN KEY (`snapshot_id`,`project_id`) REFERENCES `project_snapshots` (`id`,`project_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_psf_source` FOREIGN KEY (`source_id`,`project_id`) REFERENCES `project_sources` (`id`,`project_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_psf_version` FOREIGN KEY (`source_version_id`) REFERENCES `source_versions` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
