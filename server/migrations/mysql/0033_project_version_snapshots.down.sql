ALTER TABLE `source_versions` DROP KEY `ix_source_versions_s3_key`;
DROP TABLE IF EXISTS `project_snapshot_files`;
DROP TABLE IF EXISTS `project_snapshots`;
