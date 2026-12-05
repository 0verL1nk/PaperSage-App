// 本文件：安全恢复（单文件 / 整项目）。
// 恢复 = 新建恢复修订并推进指针，绝不改写历史；恢复前在同一事务内
// 自动保存一份 pre_restore 版本，失败整体回滚，不留半成品。
package latex

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// autoSnapshotReuseWindow 内连续触发同原因自动版本时复用上一份，
// 避免用户连续采纳 AI 改写时刷屏（pre_restore 不参与复用）。
const autoSnapshotReuseWindow = 10 * time.Minute

var (
	ErrRestoreModeInvalid    = &SnapshotError{Code: http.StatusBadRequest, Info: "请选择要恢复的范围", Reason: "restore_mode_invalid"}
	ErrRestoreFileNotInVer   = &SnapshotError{Code: http.StatusNotFound, Info: "这个版本里没有这个文件", Reason: "file_not_in_version"}
	ErrRestorePathConflict   = &SnapshotError{Code: http.StatusConflict, Info: "原来的位置已经有别的文件，请改用整项目恢复", Reason: "path_conflict"}
	ErrRestoreContentMissing = &SnapshotError{Code: http.StatusConflict, Info: "这个版本的文件内容暂时读不到，请换一个版本", Reason: "content_unavailable"}
)

// restoreTarget 是恢复目标：版本里的一个文件身份及其修订。
type restoreTarget struct {
	SourceID    store.UUID
	Path        string
	ContentType *string
	SizeBytes   int64
	VersionID   store.UUID
	Revision    int64
	S3Key       string
	SHA         string
}

// restoreAction 是对单个目标文件要执行的动作。
type restoreAction struct {
	target  restoreTarget
	file    *store.LatexFile
	create  bool // 当前没有该文件行，需要新建
	revive  bool // 行被软删，需要找回
	move    bool // 路径需要跟版本走
	content bool // 内容与当前修订不同，需要新建恢复修订
}

type restoreResponse struct {
	AlreadyCurrent       bool    `json:"already_current"`
	Restored             int     `json:"restored"`
	Moved                int     `json:"moved"`
	Revived              int     `json:"revived"`
	Deleted              int     `json:"deleted"`
	PreRestoreSnapshotID *string `json:"pre_restore_snapshot_id"`
}

func restoreTargets(ctx context.Context, tx *gorm.DB, snapshotID store.UUID) ([]restoreTarget, error) {
	var rows []struct {
		SourceID    store.UUID `gorm:"column:source_id"`
		FilePath    string     `gorm:"column:file_path"`
		ContentType *string    `gorm:"column:content_type"`
		SizeBytes   int64      `gorm:"column:size_bytes"`
		VersionID   store.UUID `gorm:"column:version_id"`
		Revision    int64      `gorm:"column:revision"`
		S3Key       string     `gorm:"column:s3_key"`
		SHA         string     `gorm:"column:content_sha256"`
	}
	if err := tx.WithContext(ctx).Raw(`
		SELECT psf.source_id, psf.file_path, psf.content_type, psf.size_bytes,
		       sv.id AS version_id, sv.revision, sv.s3_key, sv.content_sha256
		FROM project_snapshot_files psf
		JOIN source_versions sv ON sv.id = psf.source_version_id
		WHERE psf.snapshot_id = ?
		ORDER BY psf.file_path
	`, snapshotID).Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]restoreTarget, 0, len(rows))
	for i := range rows {
		out = append(out, restoreTarget{
			SourceID: rows[i].SourceID, Path: rows[i].FilePath, ContentType: rows[i].ContentType,
			SizeBytes: rows[i].SizeBytes, VersionID: rows[i].VersionID, Revision: rows[i].Revision,
			S3Key: rows[i].S3Key, SHA: rows[i].SHA,
		})
	}
	return out, nil
}

// currentVersionKeys 返回各来源当前指针指向修订的对象键与摘要。
func currentVersionKeys(ctx context.Context, tx *gorm.DB, sourceIDs []store.UUID) (map[store.UUID]store.SourceVersion, error) {
	out := make(map[store.UUID]store.SourceVersion, len(sourceIDs))
	if len(sourceIDs) == 0 {
		return out, nil
	}
	var rows []store.SourceVersion
	if err := tx.WithContext(ctx).Raw(`
		SELECT sv.* FROM source_versions sv
		JOIN project_sources ps ON ps.id = sv.source_id AND ps.current_revision = sv.revision
		WHERE sv.source_id IN ?
	`, sourceIDs).Scan(&rows).Error; err != nil {
		return nil, err
	}
	for i := range rows {
		out[rows[i].SourceID] = rows[i]
	}
	return out, nil
}

// planRestore 计算恢复动作；不写任何数据。
func (s *FilesService) planRestore(ctx context.Context, tx *gorm.DB, projectID store.UUID,
	targets []restoreTarget, mode, filePath string) ([]restoreAction, []store.LatexFile, error) {
	var files []store.LatexFile
	if err := tx.WithContext(ctx).Unscoped().Where("project_id = ?", projectID).Find(&files).Error; err != nil {
		return nil, nil, err
	}
	bySource := make(map[store.UUID]*store.LatexFile, len(files))
	activeByPath := make(map[string]*store.LatexFile, len(files))
	for i := range files {
		f := &files[i]
		if f.SourceID != nil {
			bySource[*f.SourceID] = f
		}
		if f.DeletedSeq == 0 {
			activeByPath[f.FilePath] = f
		}
	}
	if mode == "file" {
		var picked []restoreTarget
		for _, t := range targets {
			if t.Path == filePath {
				picked = append(picked, t)
			}
		}
		if len(picked) == 0 {
			return nil, nil, ErrRestoreFileNotInVer
		}
		targets = picked
	}
	targetIDs := make([]store.UUID, 0, len(targets))
	for i := range targets {
		targetIDs = append(targetIDs, targets[i].SourceID)
	}
	curVers, err := currentVersionKeys(ctx, tx, targetIDs)
	if err != nil {
		return nil, nil, err
	}
	actions := make([]restoreAction, 0, len(targets))
	for i := range targets {
		t := targets[i]
		a := restoreAction{target: t}
		if cur, ok := bySource[t.SourceID]; ok {
			a.file = cur
			a.revive = cur.DeletedSeq != 0 || cur.DeletedAt.Valid
			a.move = cur.FilePath != t.Path
			curVer, hasCur := curVers[t.SourceID]
			sameContent := hasCur && t.S3Key != "" && curVer.S3Key == t.S3Key
			if hasCur && t.SHA != "" && curVer.ContentSHA256 == t.SHA {
				sameContent = true
			}
			a.content = !sameContent
		} else {
			a.create = true
			a.content = true
			if curVer, hasCur := curVers[t.SourceID]; hasCur {
				if t.S3Key != "" && curVer.S3Key == t.S3Key {
					a.content = false
				} else if t.SHA != "" && curVer.ContentSHA256 == t.SHA {
					a.content = false
				}
			}
		}
		if mode == "file" {
			if occ, ok := activeByPath[t.Path]; ok && (occ.SourceID == nil || *occ.SourceID != t.SourceID) {
				return nil, nil, ErrRestorePathConflict
			}
		}
		actions = append(actions, a)
	}
	if mode == "file" {
		return actions, nil, nil
	}
	targetSet := make(map[store.UUID]bool, len(targets))
	for i := range targets {
		targetSet[targets[i].SourceID] = true
	}
	var extras []store.LatexFile
	for i := range files {
		f := &files[i]
		if f.DeletedSeq != 0 || f.DeletedAt.Valid {
			continue
		}
		if f.SourceID == nil || !targetSet[*f.SourceID] {
			extras = append(extras, *f)
		}
	}
	return actions, extras, nil
}

func restoreNeedsContent(a *restoreAction) bool {
	return a.content || a.create
}

// RestoreSnapshot 恢复单文件或整项目到指定版本。
func (s *FilesService) RestoreSnapshot(ctx context.Context, projectID, userID, snapshotID uuid.UUID,
	mode, filePath string) (*restoreResponse, error) {
	if err := s.verifyVersionAccess(ctx, projectID, userID); err != nil {
		return nil, err
	}
	if mode != "all" && mode != "file" {
		return nil, ErrRestoreModeInvalid
	}
	if mode == "file" && filePath == "" {
		return nil, ErrRestoreModeInvalid
	}
	pid := store.UUID{UUID: projectID}
	snap, err := s.loadSnapshot(ctx, pid, store.UUID{UUID: snapshotID})
	if err != nil {
		return nil, err
	}
	// 存量文件先惰性回填，保证恢复目标与当前状态按身份对得上。
	var missing []store.LatexFile
	if err := s.DB.WithContext(ctx).
		Where("project_id = ? AND source_id IS NULL AND deleted_seq = 0", pid).
		Find(&missing).Error; err != nil {
		return nil, err
	}
	for i := range missing {
		if err := s.backfillFileSource(ctx, missing[i].ID, userID); err != nil {
			return nil, err
		}
	}

	targets, err := restoreTargets(ctx, s.DB, snap.ID)
	if err != nil {
		return nil, err
	}
	actions, extras, err := s.planRestore(ctx, s.DB, pid, targets, mode, filePath)
	if err != nil {
		return nil, err
	}
	alreadyCurrent := len(extras) == 0
	for i := range actions {
		if actions[i].create || actions[i].revive || actions[i].move || actions[i].content {
			alreadyCurrent = false
		}
	}
	if alreadyCurrent {
		return &restoreResponse{AlreadyCurrent: true}, nil
	}
	// 预检：所有需要写回的内容对象必须可读；缺失则不做任何修改。
	for i := range actions {
		a := &actions[i]
		if !restoreNeedsContent(a) && !a.revive && !a.move {
			continue
		}
		if a.target.S3Key == "" || !s.Storage.Exists(ctx, a.target.S3Key) {
			slog.Warn("latex restore: snapshot object missing",
				"project", projectID.String(), "path", a.target.Path, "key", a.target.S3Key)
			return nil, ErrRestoreContentMissing
		}
	}

	createdBy := store.UUID{UUID: userID}
	now := time.Now().UTC()
	var resp *restoreResponse
	for attempt := 0; attempt < 3; attempt++ {
		resp, err = s.applyRestore(ctx, pid, &createdBy, actions, extras, now)
		if !errors.Is(err, errRevisionRace) {
			break
		}
		// 指针被并发推进：重新计算动作后重试。
		if actions, extras, err = s.planRestore(ctx, s.DB, pid, targets, mode, filePath); err != nil {
			return nil, err
		}
	}
	if err != nil {
		return nil, err
	}
	return resp, nil
}

func (s *FilesService) applyRestore(ctx context.Context, pid store.UUID,
	createdBy *store.UUID, actions []restoreAction, extras []store.LatexFile, now time.Time) (*restoreResponse, error) {
	resp := &restoreResponse{}
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// 保护版本与恢复同事务：失败时它也不存在。
		pre, err := s.insertSnapshotTx(tx, pid, *createdBy, SnapshotKindAuto, ReasonPreRestore, nil, nil)
		if err != nil {
			return err
		}
		preID := pre.ID.String()
		resp.PreRestoreSnapshotID = &preID
		if err := s.pruneAutoSnapshotsTx(tx, pid, ReasonPreRestore); err != nil {
			return err
		}
		// 1. 当前有、版本里没有的文件：软删（整项目恢复）。
		for i := range extras {
			if err := tx.Delete(&extras[i]).Error; err != nil {
				return err
			}
			resp.Deleted++
		}
		// 2. 需要改路径的先挪到临时路径，避免两个文件互换路径时撞唯一键。
		for i := range actions {
			a := &actions[i]
			if a.file != nil && a.move {
				tmp := "__restore_tmp__/" + a.file.ID.String()
				if err := tx.Unscoped().Model(&store.LatexFile{}).Where("id = ?", a.file.ID).
					Update("file_path", tmp).Error; err != nil {
					return err
				}
			}
		}
		// 3. 找回已删文件并把路径跟版本对齐。
		for i := range actions {
			a := &actions[i]
			if a.file == nil {
				continue
			}
			if !a.move && !a.revive {
				continue
			}
			updates := map[string]any{"file_path": a.target.Path}
			if a.revive {
				updates["deleted_at"] = nil
				updates["deleted_seq"] = 0
				resp.Revived++
			}
			if a.move {
				resp.Moved++
			}
			if err := tx.Unscoped().Model(&store.LatexFile{}).Where("id = ?", a.file.ID).
				Updates(updates).Error; err != nil {
				return err
			}
		}
		// 4. 内容有变化的：新建恢复修订并同步投影列。
		for i := range actions {
			a := &actions[i]
			if !a.content {
				continue
			}
			if _, err := publishRevision(ctx, tx, a.target.SourceID, a.target.S3Key, a.target.SHA,
				a.target.SizeBytes, createdBy, &a.target.VersionID); err != nil {
				return err
			}
			resp.Restored++
			if a.file == nil {
				continue
			}
			if err := tx.Model(&store.LatexFile{}).Where("id = ?", a.file.ID).
				Updates(map[string]any{
					"s3_key": a.target.S3Key, "size_bytes": a.target.SizeBytes,
					// content_hash 是 MD5 快速通道；恢复不读全文，置空后下次保存会走修订比对。
					"content_hash": nil, "last_saved_at": now,
				}).Error; err != nil {
				return err
			}
		}
		// 5. 当前没有文件行的：补建行（内容已在第 4 步对齐来源指针）。
		for i := range actions {
			a := &actions[i]
			if !a.create {
				continue
			}
			key := a.target.S3Key
			sid := a.target.SourceID
			row := store.LatexFile{
				ProjectID: pid, FilePath: a.target.Path, ContentType: a.target.ContentType,
				SizeBytes: a.target.SizeBytes, S3Key: &key, SourceID: &sid, LastSavedAt: &now,
			}
			if err := tx.Create(&row).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return resp, nil
}

// EnsureAutoSnapshot 创建自动版本；proposal_apply 在复用窗口内复用上一份，
// 其余原因每次都必须独立（保护点不能被合并）。
func (s *FilesService) EnsureAutoSnapshot(ctx context.Context, projectID, userID uuid.UUID,
	reason string) (*snapshotResponse, error) {
	if err := s.verifyVersionAccess(ctx, projectID, userID); err != nil {
		return nil, err
	}
	if reason == ReasonProposalApply {
		var last store.ProjectSnapshot
		err := s.DB.WithContext(ctx).
			Where("project_id = ? AND kind = ? AND reason = ?",
				store.UUID{UUID: projectID}, SnapshotKindAuto, reason).
			Order("created_at DESC").First(&last).Error
		if err == nil && time.Since(last.CreatedAt) < autoSnapshotReuseWindow {
			out := toSnapshotResponse(&last, 0)
			return &out, nil
		}
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
	}
	return s.CreateSnapshot(ctx, projectID, userID, "", "", SnapshotKindAuto, reason)
}
