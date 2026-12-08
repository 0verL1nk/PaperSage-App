-- 结构化参考文献聚合根（HELE-119 竖切 1，MySQL/TiDB 方言）。
-- identity_hash 只用于查重候选，不设唯一约束；cite_key 在活跃行内唯一。

CREATE TABLE `project_references` (
  `id` char(32) NOT NULL,
  `project_id` char(32) NOT NULL,
  `cite_key` varchar(64) NOT NULL,
  `entry_type` varchar(32) NOT NULL DEFAULT 'article',
  `title` varchar(500) NOT NULL,
  `title_norm` varchar(500) NOT NULL,
  `identity_hash` varchar(96) NOT NULL,
  `authors_json` json NOT NULL,
  `year` int DEFAULT NULL,
  `venue` varchar(300) NOT NULL DEFAULT '',
  `doi` varchar(128) DEFAULT NULL,
  `arxiv_id` varchar(64) DEFAULT NULL,
  `abstract` text DEFAULT NULL,
  `fields_json` json NOT NULL,
  `raw_bibtex` text DEFAULT NULL,
  `bib_path` varchar(500) NOT NULL DEFAULT '',
  `bib_sync_hash` varchar(96) NOT NULL DEFAULT '',
  `sync_hash` varchar(96) NOT NULL,
  `linked_source_id` char(32) DEFAULT NULL,
  `import_origin` varchar(16) NOT NULL,
  `revision` bigint NOT NULL DEFAULT 1,
  `created_by` char(32) DEFAULT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  `deleted_at` datetime(6) DEFAULT NULL,
  `deleted_seq` bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_references_cite` (`project_id`,`cite_key`,`deleted_seq`),
  KEY `ix_project_references_identity` (`project_id`,`identity_hash`),
  KEY `ix_project_references_doi` (`project_id`,`doi`),
  KEY `ix_project_references_arxiv` (`project_id`,`arxiv_id`),
  KEY `ix_project_references_source` (`project_id`,`linked_source_id`),
  KEY `idx_project_references_deleted_at` (`deleted_at`),
  CONSTRAINT `ck_project_references_revision` CHECK (`revision` >= 1),
  CONSTRAINT `fk_project_references_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_project_references_source` FOREIGN KEY (`linked_source_id`) REFERENCES `project_sources` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

ALTER TABLE `agent_evidence` ADD COLUMN `source_segment_id` char(32) DEFAULT NULL;
ALTER TABLE `agent_evidence` ADD COLUMN `cite_key` varchar(64) DEFAULT NULL;
