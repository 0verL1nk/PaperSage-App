-- RAG 上下文增强分块（HELE-119 竖切 2）。
-- context_prefix：确定性结构化前缀（[cite_key | title | 第一作者, year | p.N]），
--   由结构化字段拼装，供 embedding 与 BM25 使用；返回给用户的仍是干净 content。
-- MySQL 的 TEXT 列不能带字面 DEFAULT，故先可空加列 → 回填 → 收紧为 NOT NULL，
-- 保证已有分块行升级时不因 NOT NULL 失败。
ALTER TABLE `rag_chunks` ADD COLUMN `context_prefix` text NULL;
UPDATE `rag_chunks` SET `context_prefix` = '' WHERE `context_prefix` IS NULL;
ALTER TABLE `rag_chunks` MODIFY COLUMN `context_prefix` text NOT NULL;

-- chunk_version：分块/前缀契约版本，便于代次重建判定（v1 = 无前缀旧数据）。
ALTER TABLE `rag_chunks` ADD COLUMN `chunk_version` varchar(16) NOT NULL DEFAULT 'v1';
