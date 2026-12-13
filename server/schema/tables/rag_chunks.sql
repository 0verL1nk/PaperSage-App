-- rag_chunks 表结构（MySQL/TiDB 方言，真相源）
-- cmd/generate 基于这些 SQL 建库并生成 DAO；改表先改这里，
-- 再 `make generate-dao SCHEMA_DSN=...` 重新生成。

CREATE TABLE `rag_chunks` (
  `id` varchar(80) NOT NULL,
  `project_id` char(32) NOT NULL,
  `source_type` varchar(20) NOT NULL DEFAULT 'document',
  `source_id` char(32) NOT NULL,
  `source_name` varchar(255) NOT NULL DEFAULT '',
  `chunk_idx` int NOT NULL DEFAULT '0',
  `content` text NOT NULL,
  -- 确定性结构化前缀（[cite_key | title | 第一作者, year | p.N]），供 embedding 与
  -- BM25 使用；返回给模型/前端的仍是干净 content（HELE-119 竖切 2）。
  `context_prefix` text NOT NULL,
  -- 分块/前缀契约版本；v1=无前缀旧数据，便于代次重建判定。
  `chunk_version` varchar(16) NOT NULL DEFAULT 'v1',
  `created_at` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  -- 索引代次：片段归属哪一代；检索只命中项目当前 active 的代次。
  -- 见 docs/project/12-ai-writing-design.md §6.3（建新代次—校验—切换活动代次）。
  `generation` bigint NOT NULL DEFAULT '1',
  `embedding` vector DEFAULT NULL,
  KEY `ix_rag_chunks_project` (`project_id`),
  KEY `ix_rag_chunks_source` (`source_type`,`source_id`),
  KEY `ix_rag_chunks_generation` (`project_id`,`generation`),
  PRIMARY KEY (`id`) /*T![clustered_index] CLUSTERED */,
  CONSTRAINT `fk_rc_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
