-- project_snapshots 表结构（MySQL/TiDB 方言，真相源）
-- 用户可见的「版本」= 文件身份 → 修订 的指针集合；内容仍由 source_versions 承载。

CREATE TABLE `project_snapshots` (
  `id` char(32) NOT NULL,
  `project_id` char(32) NOT NULL,
  `name` varchar(50) DEFAULT NULL,
  `kind` varchar(16) NOT NULL,
  `reason` varchar(32) NOT NULL DEFAULT '',
  `note` varchar(200) DEFAULT NULL,
  `file_count` int NOT NULL DEFAULT '0',
  `total_bytes` bigint NOT NULL DEFAULT '0',
  `created_by` char(32) DEFAULT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_snapshots_id_project` (`id`,`project_id`),
  UNIQUE KEY `uq_project_snapshots_name` (`project_id`,`name`),
  KEY `ix_project_snapshots_project_created` (`project_id`,`created_at`),
  CONSTRAINT `ck_project_snapshots_file_count` CHECK (`file_count` >= 0),
  CONSTRAINT `ck_project_snapshots_total_bytes` CHECK (`total_bytes` >= 0),
  CONSTRAINT `fk_project_snapshots_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_project_snapshots_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
