// 本文件：版本留存与对象回收（GC）。
// 修订留存 = 最近 N 个 ∪ M 天内 ∪ 被任意版本引用的；当前修订永不删。
// 对象回收只走 latex_object_cleanups 队列，删除前再次确认无任何修订引用。
package latex

import (
	"context"
	"log/slog"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// objectCleanupMinAge 对象入队后至少保留 7 天才实际删除：兜底防止
// 入队与正在读取的请求竞态。
const objectCleanupMinAge = 7 * 24 * time.Hour

// enqueueObjectCleanupIfUnreferenced 在对象已无任何修订引用时入队回收；
// 仍被引用（含并发重新写入同内容）则什么都不做。
func (s *FilesService) enqueueObjectCleanupIfUnreferenced(ctx context.Context, projectID store.UUID, key string) {
	if key == "" {
		return
	}
	var refs int64
	if err := s.DB.WithContext(ctx).Model(&store.SourceVersion{}).
		Where("s3_key = ?", key).Count(&refs).Error; err != nil {
		slog.Warn("latex gc: reference check failed", "key", key, "err", err)
		return
	}
	if refs > 0 {
		return
	}
	row := store.LatexObjectCleanup{ProjectID: projectID, ObjectKey: key}
	if err := s.DB.WithContext(ctx).
		Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
		slog.Warn("latex gc: enqueue failed", "key", key, "err", err)
	}
}

func versionIDs(versions []store.SourceVersion) []store.UUID {
	ids := make([]store.UUID, 0, len(versions))
	for i := range versions {
		ids = append(ids, versions[i].ID)
	}
	return ids
}

// pruneSourceVersions 按留存策略删除过期修订并入队回收对象。
// 返回删除的修订数。被任意用户可见版本引用的修订永不删除（外键 RESTRICT 兜底）。
func (s *FilesService) pruneSourceVersions(ctx context.Context, sourceID store.UUID) (int, error) {
	r := s.Retention
	if r.MaxRevisions <= 0 {
		return 0, nil
	}
	var src store.ProjectSource
	if err := s.DB.WithContext(ctx).Where("id = ?", sourceID).First(&src).Error; err != nil {
		return 0, err
	}
	var versions []store.SourceVersion
	if err := s.DB.WithContext(ctx).Where("source_id = ?", sourceID).
		Order("revision").Find(&versions).Error; err != nil {
		return 0, err
	}
	if int64(len(versions)) <= r.MaxRevisions {
		return 0, nil
	}
	// 候选 = 修订号不在「最近 MaxRevisions」、创建时间早于保留窗口、且未被版本引用的。
	// 时间与引用判断在 Go 侧做：跨库 SQL 的时间比较格式不一致，容易静默漏删。
	cutoff := time.Now().UTC().AddDate(0, 0, -r.RetentionDays)
	referenced := make(map[store.UUID]bool)
	var refRows []struct {
		SourceVersionID store.UUID `gorm:"column:source_version_id"`
	}
	if err := s.DB.WithContext(ctx).Raw(`
		SELECT DISTINCT source_version_id FROM project_snapshot_files
		WHERE source_version_id IN ?
	`, versionIDs(versions)).Scan(&refRows).Error; err != nil {
		return 0, err
	}
	for _, r := range refRows {
		referenced[r.SourceVersionID] = true
	}
	var candidates []store.SourceVersion
	for i := range versions {
		v := &versions[i]
		if v.Revision > src.CurrentRevision-r.MaxRevisions ||
			v.CreatedAt.After(cutoff) ||
			referenced[v.ID] {
			continue
		}
		candidates = append(candidates, *v)
	}
	deleted := 0
	for i := range candidates {
		v := &candidates[i]
		// 删除行与回收意图同事务；对象只在无引用时入队。
		err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			res := tx.Where("id = ? AND NOT EXISTS (SELECT 1 FROM project_snapshot_files psf WHERE psf.source_version_id = source_versions.id)",
				v.ID).Delete(&store.SourceVersion{})
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected == 0 {
				return nil // 被并发创建的版本引用，保留
			}
			var refs int64
			if err := tx.Model(&store.SourceVersion{}).Where("s3_key = ?", v.S3Key).Count(&refs).Error; err != nil {
				return err
			}
			if refs > 0 {
				return nil
			}
			row := store.LatexObjectCleanup{ProjectID: src.ProjectID, ObjectKey: v.S3Key}
			return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error
		})
		if err != nil {
			return deleted, err
		}
		deleted++
	}
	return deleted, nil
}

// pruneAutoSnapshots 自动版本按原因分组保留最近 AutoSnapshotMax 份。
// 手动版本永不自动清理（创建时受 ManualMax 约束）。
func (s *FilesService) pruneAutoSnapshots(ctx context.Context, projectID store.UUID, reason string) error {
	max := s.Retention.AutoSnapshotMax
	if max <= 0 {
		return nil
	}
	var ids []store.UUID
	if err := s.DB.WithContext(ctx).Raw(`
		SELECT id FROM project_snapshots
		WHERE project_id = ? AND kind = 'auto' AND reason = ?
		ORDER BY created_at DESC, id DESC
	`, projectID, reason).Scan(&ids).Error; err != nil {
		return err
	}
	if int64(len(ids)) <= max {
		return nil
	}
	return s.DB.WithContext(ctx).Where("id IN ?", ids[max:]).Delete(&store.ProjectSnapshot{}).Error
}

// pruneAllAutoSnapshots 覆盖所有项目/原因（GC ticker 用）。
func (s *FilesService) pruneAllAutoSnapshots(ctx context.Context) error {
	type group struct {
		ProjectID store.UUID
		Reason    string
	}
	var groups []group
	if err := s.DB.WithContext(ctx).Model(&store.ProjectSnapshot{}).
		Select("project_id, reason").
		Where("kind = 'auto'").Group("project_id, reason").Scan(&groups).Error; err != nil {
		return err
	}
	for _, g := range groups {
		if err := s.pruneAutoSnapshots(ctx, g.ProjectID, g.Reason); err != nil {
			slog.Warn("latex gc: prune auto snapshots failed", "project", g.ProjectID.String(), "err", err)
		}
	}
	return nil
}

// pruneAllSourceVersions 对修订数超过上限的 LaTeX 来源逐个执行留存清理。
func (s *FilesService) pruneAllSourceVersions(ctx context.Context) error {
	var rows []struct {
		SourceID store.UUID `gorm:"column:source_id"`
	}
	if err := s.DB.WithContext(ctx).Raw(`
		SELECT sv.source_id FROM source_versions sv
		JOIN project_sources ps ON ps.id = sv.source_id AND ps.kind = 'latex'
		GROUP BY sv.source_id HAVING COUNT(*) > ?
	`, s.Retention.MaxRevisions).Scan(&rows).Error; err != nil {
		return err
	}
	sourceIDs := make([]store.UUID, 0, len(rows))
	for i := range rows {
		sourceIDs = append(sourceIDs, rows[i].SourceID)
	}
	for _, id := range sourceIDs {
		if _, err := s.pruneSourceVersions(ctx, id); err != nil {
			slog.Warn("latex gc: prune versions failed", "source", id.String(), "err", err)
		}
	}
	return nil
}

// drainCleanupQueue 处理回收队列：再次确认无引用后删对象；失败累加重试。
func (s *FilesService) drainCleanupQueue(ctx context.Context) error {
	var rows []store.LatexObjectCleanup
	cutoff := time.Now().UTC().Add(-objectCleanupMinAge)
	if err := s.DB.WithContext(ctx).
		Where("created_at < ?", cutoff).Order("created_at").Limit(200).Find(&rows).Error; err != nil {
		return err
	}
	for i := range rows {
		row := &rows[i]
		var refs int64
		if err := s.DB.WithContext(ctx).Model(&store.SourceVersion{}).
			Where("s3_key = ?", row.ObjectKey).Count(&refs).Error; err != nil {
			slog.Warn("latex gc: reference recheck failed", "key", row.ObjectKey, "err", err)
			continue
		}
		if refs > 0 {
			// 同内容又被保存过：对象已重新被引用，撤销回收意图。
			_ = s.DB.WithContext(ctx).Where("id = ?", row.ID).Delete(&store.LatexObjectCleanup{}).Error
			continue
		}
		if err := s.Storage.Delete(ctx, row.ObjectKey); err != nil {
			msg := []rune(err.Error())
			if len(msg) > 32 {
				msg = msg[:32]
			}
			if uerr := s.DB.WithContext(ctx).Model(&store.LatexObjectCleanup{}).Where("id = ?", row.ID).
				Updates(map[string]any{"attempts": row.Attempts + 1, "last_error": string(msg)}).Error; uerr != nil {
				slog.Warn("latex gc: record failure failed", "key", row.ObjectKey, "err", uerr)
			}
			continue
		}
		if err := s.DB.WithContext(ctx).Where("id = ?", row.ID).Delete(&store.LatexObjectCleanup{}).Error; err != nil {
			slog.Warn("latex gc: delete queue row failed", "key", row.ObjectKey, "err", err)
		}
	}
	return nil
}

// RunGCRound 执行一轮留存清理与对象回收。测试可直接同步调用；
// 单实例部署由 bootstrap 按 GCInterval 周期触发。
func (s *FilesService) RunGCRound(ctx context.Context) {
	if err := s.pruneAllAutoSnapshots(ctx); err != nil {
		slog.Warn("latex gc: auto snapshot sweep failed", "err", err)
	}
	if err := s.pruneAllSourceVersions(ctx); err != nil {
		slog.Warn("latex gc: version sweep failed", "err", err)
	}
	if err := s.drainCleanupQueue(ctx); err != nil {
		slog.Warn("latex gc: cleanup queue drain failed", "err", err)
	}
}

// StartGCRunner 启动周期 GC（进程生命周期，ctx 取消即停）。
func (s *FilesService) StartGCRunner(ctx context.Context) {
	interval := s.Retention.GCInterval
	if interval <= 0 {
		interval = 6 * time.Hour
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.RunGCRound(ctx)
			}
		}
	}()
}
