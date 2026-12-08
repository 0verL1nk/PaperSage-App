-- 规范库按场景筛选（HELE-119 竖切 1）。不新增列、不新增表。
CREATE INDEX IF NOT EXISTS ix_norm_entries_scenario ON norm_entries (scenario);
