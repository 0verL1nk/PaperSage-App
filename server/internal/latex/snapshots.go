// 本文件：用户可见的「版本」（project_snapshots / project_snapshot_files）
// 与文件级对比。版本只是「文件身份 → 修订」的指针集合，零内容复制；
// 对比由服务端取两侧文本、客户端 Monaco 计算红绿。
package latex

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/dto"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// 版本种类与自动触发原因（与前端 versions.reason.* 文案一一对应）。
const (
	SnapshotKindManual = "manual"
	SnapshotKindAuto   = "auto"

	ReasonProposalApply = "proposal_apply"
	ReasonSyncImport    = "sync_import"
	ReasonPreRestore    = "pre_restore"
	ReasonImport        = "import"
)

const (
	snapshotNameMaxRunes = 50
	snapshotNoteMaxRunes = 200
	diffMaxBytes         = 2 << 20 // 文本对比上限 2 MB
)

// SnapshotError 是可映射为 {code,info,data.reason} 的业务错误。
type SnapshotError struct {
	Code   int
	Info   string
	Reason string
}

func (e *SnapshotError) Error() string { return e.Info }

var (
	ErrSnapshotNameRequired = &SnapshotError{Code: http.StatusBadRequest, Info: "请给这个版本起个名字", Reason: "name_required"}
	ErrSnapshotNameTooLong  = &SnapshotError{Code: http.StatusBadRequest, Info: "版本名称最多 50 个字", Reason: "name_too_long"}
	ErrSnapshotNameDup      = &SnapshotError{Code: http.StatusConflict, Info: "已有同名版本，请换一个名字", Reason: "name_duplicate"}
	ErrSnapshotManualLimit  = &SnapshotError{Code: http.StatusConflict, Info: "最多保留 100 个手动版本，请先删除不用的版本", Reason: "manual_limit"}
	ErrSnapshotNotFound     = &SnapshotError{Code: http.StatusNotFound, Info: "这个版本已经不在历史里了。", Reason: "not_found"}
	ErrSnapshotBadReason    = &SnapshotError{Code: http.StatusBadRequest, Info: "不支持的自动版本原因", Reason: "bad_reason"}
)

// ── DTO ──

type snapshotResponse struct {
	ID               string       `json:"id"`
	Name             *string      `json:"name"`
	Kind             string       `json:"kind"`
	Reason           string       `json:"reason"`
	Note             *string      `json:"note"`
	FileCount        int          `json:"file_count"`
	TotalBytes       int64        `json:"total_bytes"`
	ChangedFileCount int          `json:"changed_file_count"`
	CreatedBy        *string      `json:"created_by"`
	CreatedAt        dto.JSONTime `json:"created_at"`
}

func toSnapshotResponse(snap *store.ProjectSnapshot, changed int) snapshotResponse {
	r := snapshotResponse{
		ID: snap.ID.String(), Name: snap.Name, Kind: snap.Kind, Reason: snap.Reason,
		Note: snap.Note, FileCount: snap.FileCount, TotalBytes: snap.TotalBytes,
		ChangedFileCount: changed, CreatedAt: dto.JSONTime{Time: snap.CreatedAt},
	}
	if snap.CreatedBy != nil {
		s := snap.CreatedBy.String()
		r.CreatedBy = &s
	}
	return r
}

// snapshotFileRow 是版本内文件在某一侧的展开（身份 + 路径 + 修订）。
type snapshotFileRow struct {
	SourceID    store.UUID `gorm:"column:source_id"`
	FilePath    string     `gorm:"column:file_path"`
	ContentType *string    `gorm:"column:content_type"`
	SizeBytes   int64      `gorm:"column:size_bytes"`
	VersionID   store.UUID `gorm:"column:version_id"`
	Revision    int64      `gorm:"column:revision"`
}

type fileChange struct {
	SourceID     string  `json:"source_id"`
	FilePath     string  `json:"file_path"`
	SnapshotPath string  `json:"snapshot_path"`
	AgainstPath  string  `json:"against_path"`
	Status       string  `json:"status"`
	ContentType  *string `json:"content_type"`
	IsBinary     bool    `json:"is_binary"`
	OldRevision  int64   `json:"old_revision"`
	NewRevision  int64   `json:"new_revision"`
	OldSize      int64   `json:"old_size"`
	NewSize      int64   `json:"new_size"`
}

type snapshotFilesResponse struct {
	Snapshot snapshotResponse  `json:"snapshot"`
	Against  *snapshotResponse `json:"against"`
	Files    []fileChange      `json:"files"`
}

type snapshotDiffResponse struct {
	FilePath       string `json:"file_path"`
	OldText        string `json:"old_text"`
	NewText        string `json:"new_text"`
	OldRevision    int64  `json:"old_revision"`
	NewRevision    int64  `json:"new_revision"`
	IsBinary       bool   `json:"is_binary"`
	TooLarge       bool   `json:"too_large"`
	OldSize        int64  `json:"old_size"`
	NewSize        int64  `json:"new_size"`
	OldDownloadURL string `json:"old_download_url"`
	NewDownloadURL string `json:"new_download_url"`
}

// ── 服务 ──

func (s *FilesService) loadSnapshot(ctx context.Context, projectID, snapshotID store.UUID) (*store.ProjectSnapshot, error) {
	var snap store.ProjectSnapshot
	err := s.DB.WithContext(ctx).
		Where("id = ? AND project_id = ?", snapshotID, projectID).First(&snap).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrSnapshotNotFound
	}
	if err != nil {
		return nil, err
	}
	return &snap, nil
}

// snapshotRows 读一个版本的指针集合（单语句一致视图）。
func (s *FilesService) snapshotRows(ctx context.Context, snapshotID store.UUID) ([]snapshotFileRow, error) {
	var rows []snapshotFileRow
	err := s.DB.WithContext(ctx).Raw(`
		SELECT psf.source_id, psf.file_path, psf.content_type, psf.size_bytes,
		       sv.id AS version_id, sv.revision
		FROM project_snapshot_files psf
		JOIN source_versions sv ON sv.id = psf.source_version_id
		WHERE psf.snapshot_id = ?
		ORDER BY psf.file_path
	`, snapshotID).Scan(&rows).Error
	return rows, err
}

// currentRows 读项目当前全部活跃文件（身份 + 当前修订）。
func (s *FilesService) currentRows(ctx context.Context, projectID store.UUID) ([]snapshotFileRow, error) {
	var rows []snapshotFileRow
	err := s.DB.WithContext(ctx).Raw(`
		SELECT lf.source_id, lf.file_path, lf.content_type, lf.size_bytes,
		       sv.id AS version_id, sv.revision
		FROM latex_files lf
		JOIN project_sources src ON src.id = lf.source_id
		JOIN source_versions sv ON sv.source_id = src.id AND sv.revision = src.current_revision
		WHERE lf.project_id = ? AND lf.deleted_seq = 0 AND lf.source_id IS NOT NULL
		ORDER BY lf.file_path
	`, projectID).Scan(&rows).Error
	return rows, err
}

// changedCounts 批量计算各版本与当前内容的差异文件数（新增+修改+删除）。
func (s *FilesService) changedCounts(ctx context.Context, projectID store.UUID, snapshotIDs []store.UUID) (map[store.UUID]int, error) {
	counts := make(map[store.UUID]int, len(snapshotIDs))
	if len(snapshotIDs) == 0 {
		return counts, nil
	}
	type changedRow struct {
		SnapshotID       store.UUID  `gorm:"column:snapshot_id"`
		SourceID         store.UUID  `gorm:"column:source_id"`
		SourceVersionID  store.UUID  `gorm:"column:source_version_id"`
		LfDeletedSeq     *int64      `gorm:"column:lf_deleted_seq"`
		CurrentVersionID *store.UUID `gorm:"column:current_version_id"`
	}
	var rows []changedRow
	if err := s.DB.WithContext(ctx).Raw(`
		SELECT psf.snapshot_id, psf.source_id, psf.source_version_id,
		       lf.deleted_seq AS lf_deleted_seq,
		       sv.id AS current_version_id
		FROM project_snapshot_files psf
		LEFT JOIN latex_files lf ON lf.source_id = psf.source_id
		LEFT JOIN project_sources src ON src.id = psf.source_id
		LEFT JOIN source_versions sv ON sv.source_id = psf.source_id AND sv.revision = src.current_revision
		WHERE psf.snapshot_id IN ?
	`, snapshotIDs).Scan(&rows).Error; err != nil {
		return nil, err
	}
	type sourceSet map[store.UUID]bool
	sets := make(map[store.UUID]sourceSet, len(snapshotIDs))
	for _, id := range snapshotIDs {
		sets[id] = sourceSet{}
	}
	for i := range rows {
		r := &rows[i]
		sets[r.SnapshotID][r.SourceID] = true
		switch {
		case r.LfDeletedSeq == nil || *r.LfDeletedSeq > 0:
			counts[r.SnapshotID]++ // 版本后有文件被删
		case r.CurrentVersionID == nil || *r.CurrentVersionID != r.SourceVersionID:
			counts[r.SnapshotID]++ // 内容被改过
		}
	}
	var activeSources []store.UUID
	if err := s.DB.WithContext(ctx).Raw(`
		SELECT lf.source_id FROM latex_files lf
		WHERE lf.project_id = ? AND lf.deleted_seq = 0 AND lf.source_id IS NOT NULL
	`, projectID).Scan(&activeSources).Error; err != nil {
		return nil, err
	}
	for _, src := range activeSources {
		for _, id := range snapshotIDs {
			if !sets[id][src] {
				counts[id]++ // 版本后新增的文件
			}
		}
	}
	return counts, nil
}

// verifyVersionAccess 非 owner 一律 404（与现有约定一致，不泄露资源存在性）。
func (s *FilesService) verifyVersionAccess(ctx context.Context, projectID, userID uuid.UUID) error {
	if err := s.verifyProjectAccess(ctx, projectID, userID); err != nil {
		return ErrSnapshotNotFound
	}
	return nil
}

// ListSnapshots 版本列表（按创建时间倒序，分页）。
func (s *FilesService) ListSnapshots(ctx context.Context, projectID, userID uuid.UUID, limit int, before *time.Time) ([]snapshotResponse, *time.Time, error) {
	if err := s.verifyVersionAccess(ctx, projectID, userID); err != nil {
		return nil, nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	q := s.DB.WithContext(ctx).Where("project_id = ?", store.UUID{UUID: projectID})
	if before != nil {
		q = q.Where("created_at < ?", before.UTC())
	}
	var rows []store.ProjectSnapshot
	if err := q.Order("created_at DESC, id DESC").Limit(limit + 1).Find(&rows).Error; err != nil {
		return nil, nil, err
	}
	var next *time.Time
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[len(rows)-1].CreatedAt
		next = &last
	}
	ids := make([]store.UUID, 0, len(rows))
	for i := range rows {
		ids = append(ids, rows[i].ID)
	}
	counts, err := s.changedCounts(ctx, store.UUID{UUID: projectID}, ids)
	if err != nil {
		return nil, nil, err
	}
	out := make([]snapshotResponse, 0, len(rows))
	for i := range rows {
		out = append(out, toSnapshotResponse(&rows[i], counts[rows[i].ID]))
	}
	return out, next, nil
}

// CreateSnapshot 手动（name 必填）或自动（reason 必填）创建版本。
// 创建前对所有未版本化的文件做惰性回填，保证指针集合完整。
func (s *FilesService) CreateSnapshot(ctx context.Context, projectID, userID uuid.UUID,
	name, note, kind, reason string) (*snapshotResponse, error) {
	if err := s.verifyVersionAccess(ctx, projectID, userID); err != nil {
		return nil, err
	}
	var namePtr, notePtr *string
	switch kind {
	case SnapshotKindManual:
		n := strings.TrimSpace(name)
		if n == "" {
			return nil, ErrSnapshotNameRequired
		}
		if utf8.RuneCountInString(n) > snapshotNameMaxRunes {
			return nil, ErrSnapshotNameTooLong
		}
		namePtr = &n
		var dup int64
		if err := s.DB.WithContext(ctx).Model(&store.ProjectSnapshot{}).
			Where("project_id = ? AND name = ?", store.UUID{UUID: projectID}, n).Count(&dup).Error; err != nil {
			return nil, err
		}
		if dup > 0 {
			return nil, ErrSnapshotNameDup
		}
		var manual int64
		if err := s.DB.WithContext(ctx).Model(&store.ProjectSnapshot{}).
			Where("project_id = ? AND kind = ?", store.UUID{UUID: projectID}, SnapshotKindManual).Count(&manual).Error; err != nil {
			return nil, err
		}
		if manual >= s.Retention.ManualMax {
			return nil, ErrSnapshotManualLimit
		}
	case SnapshotKindAuto:
		switch reason {
		case ReasonSyncImport, ReasonImport, ReasonProposalApply, ReasonPreRestore:
		default:
			return nil, ErrSnapshotBadReason
		}
	default:
		return nil, ErrSnapshotBadReason
	}
	if t := strings.TrimSpace(note); t != "" {
		runes := []rune(t)
		if len(runes) > snapshotNoteMaxRunes {
			runes = runes[:snapshotNoteMaxRunes]
		}
		v := string(runes)
		notePtr = &v
	}

	// 惰性回填：快照是指针集合，每个活跃文件都必须有来源。
	var missing []store.LatexFile
	if err := s.DB.WithContext(ctx).
		Where("project_id = ? AND source_id IS NULL", store.UUID{UUID: projectID}).
		Find(&missing).Error; err != nil {
		return nil, err
	}
	for i := range missing {
		if err := s.backfillFileSource(ctx, missing[i].ID, userID); err != nil {
			return nil, err
		}
	}

	pid := store.UUID{UUID: projectID}
	createdBy := store.UUID{UUID: userID}
	var created *snapshotResponse
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		snap, err := s.insertSnapshotTx(tx, pid, createdBy, kind, reason, namePtr, notePtr)
		if err != nil {
			return err
		}
		if kind == SnapshotKindAuto {
			if err := s.pruneAutoSnapshotsTx(tx, pid, reason); err != nil {
				return err
			}
		}
		out := toSnapshotResponse(snap, 0)
		created = &out
		return nil
	})
	if err != nil {
		if isUniqueViolation(err) {
			return nil, ErrSnapshotNameDup
		}
		return nil, err
	}
	return created, nil
}

// insertSnapshotTx 在事务内按「当前全部活跃文件」写入版本头与文件指针。
// 手动创建、自动保护（恢复前 / AI 改写前）共用同一条路径。
func (s *FilesService) insertSnapshotTx(tx *gorm.DB, pid, createdBy store.UUID,
	kind, reason string, name, note *string) (*store.ProjectSnapshot, error) {
	var rows []snapshotFileRow
	if err := tx.Raw(`
		SELECT lf.source_id, lf.file_path, lf.content_type, lf.size_bytes,
		       sv.id AS version_id, sv.revision
		FROM latex_files lf
		JOIN project_sources src ON src.id = lf.source_id
		JOIN source_versions sv ON sv.source_id = src.id AND sv.revision = src.current_revision
		WHERE lf.project_id = ? AND lf.deleted_seq = 0 AND lf.source_id IS NOT NULL
		ORDER BY lf.file_path
	`, pid).Scan(&rows).Error; err != nil {
		return nil, err
	}
	var total int64
	files := make([]store.ProjectSnapshotFile, 0, len(rows))
	for i := range rows {
		total += rows[i].SizeBytes
		files = append(files, store.ProjectSnapshotFile{
			ProjectID: pid, SourceID: rows[i].SourceID, SourceVersionID: rows[i].VersionID,
			FilePath: rows[i].FilePath, ContentType: rows[i].ContentType, SizeBytes: rows[i].SizeBytes,
		})
	}
	snap := store.ProjectSnapshot{
		ProjectID: pid, Name: name, Kind: kind, Reason: reason, Note: note,
		FileCount: len(files), TotalBytes: total, CreatedBy: &createdBy,
	}
	if err := tx.Create(&snap).Error; err != nil {
		return nil, err
	}
	for i := range files {
		files[i].SnapshotID = snap.ID
	}
	if len(files) > 0 {
		if err := tx.CreateInBatches(&files, 200).Error; err != nil {
			return nil, err
		}
	}
	return &snap, nil
}

// isUniqueViolation 兼容 SQLite / PG / MySQL 的唯一键冲突判定。
func isUniqueViolation(err error) bool {
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique") || strings.Contains(msg, "duplicate")
}

// DeleteSnapshot 删除版本记录（手动/自动均可），只删标签行，
// 不动任何文件与修订；内容由留存策略回收。
func (s *FilesService) DeleteSnapshot(ctx context.Context, projectID, userID, snapshotID uuid.UUID) error {
	if err := s.verifyVersionAccess(ctx, projectID, userID); err != nil {
		return err
	}
	snap, err := s.loadSnapshot(ctx, store.UUID{UUID: projectID}, store.UUID{UUID: snapshotID})
	if err != nil {
		return err
	}
	return s.DB.WithContext(ctx).Where("id = ? AND project_id = ?", snap.ID, snap.ProjectID).
		Delete(&store.ProjectSnapshot{}).Error
}

// resolveVersion 在「当前内容」或「另一个版本」中定位某文件身份的修订。
func (s *FilesService) resolveVersion(ctx context.Context, projectID store.UUID, against string,
	sourceID *store.UUID, path string) (*store.SourceVersion, string, error) {
	var rows []snapshotFileRow
	if against == "current" {
		var err error
		if sourceID != nil {
			err = s.DB.WithContext(ctx).Raw(`
				SELECT lf.source_id, lf.file_path, lf.content_type, lf.size_bytes,
				       sv.id AS version_id, sv.revision
				FROM latex_files lf
				JOIN project_sources src ON src.id = lf.source_id
				JOIN source_versions sv ON sv.source_id = src.id AND sv.revision = src.current_revision
				WHERE lf.project_id = ? AND lf.source_id = ? AND lf.deleted_seq = 0
			`, projectID, *sourceID).Scan(&rows).Error
		} else {
			err = s.DB.WithContext(ctx).Raw(`
				SELECT lf.source_id, lf.file_path, lf.content_type, lf.size_bytes,
				       sv.id AS version_id, sv.revision
				FROM latex_files lf
				JOIN project_sources src ON src.id = lf.source_id
				JOIN source_versions sv ON sv.source_id = src.id AND sv.revision = src.current_revision
				WHERE lf.project_id = ? AND lf.file_path = ? AND lf.deleted_seq = 0
			`, projectID, path).Scan(&rows).Error
		}
		if err != nil {
			return nil, "", err
		}
	} else {
		targetID, err := uuid.Parse(against)
		if err != nil {
			return nil, "", ErrSnapshotBadReason
		}
		if _, err := s.loadSnapshot(ctx, projectID, store.UUID{UUID: targetID}); err != nil {
			return nil, "", err
		}
		if sourceID != nil {
			err = s.DB.WithContext(ctx).Raw(`
				SELECT psf.source_id, psf.file_path, psf.content_type, psf.size_bytes,
				       sv.id AS version_id, sv.revision
				FROM project_snapshot_files psf
				JOIN source_versions sv ON sv.id = psf.source_version_id
				WHERE psf.snapshot_id = ? AND psf.source_id = ?
			`, store.UUID{UUID: targetID}, *sourceID).Scan(&rows).Error
		} else {
			err = s.DB.WithContext(ctx).Raw(`
				SELECT psf.source_id, psf.file_path, psf.content_type, psf.size_bytes,
				       sv.id AS version_id, sv.revision
				FROM project_snapshot_files psf
				JOIN source_versions sv ON sv.id = psf.source_version_id
				WHERE psf.snapshot_id = ? AND psf.file_path = ?
			`, store.UUID{UUID: targetID}, path).Scan(&rows).Error
		}
		if err != nil {
			return nil, "", err
		}
	}
	if len(rows) == 0 {
		return nil, "", nil
	}
	var ver store.SourceVersion
	if err := s.DB.WithContext(ctx).Where("id = ?", rows[0].VersionID).First(&ver).Error; err != nil {
		return nil, "", err
	}
	return &ver, rows[0].FilePath, nil
}

// SnapshotFiles 按文件身份对齐两侧，返回新增/修改/删除/未变。
func (s *FilesService) SnapshotFiles(ctx context.Context, projectID, userID, snapshotID uuid.UUID,
	against string) (*snapshotFilesResponse, error) {
	if err := s.verifyVersionAccess(ctx, projectID, userID); err != nil {
		return nil, err
	}
	pid := store.UUID{UUID: projectID}
	snap, err := s.loadSnapshot(ctx, pid, store.UUID{UUID: snapshotID})
	if err != nil {
		return nil, err
	}
	left, err := s.snapshotRows(ctx, snap.ID)
	if err != nil {
		return nil, err
	}
	var right []snapshotFileRow
	var againstSnap *store.ProjectSnapshot
	if against == "current" {
		right, err = s.currentRows(ctx, pid)
		if err != nil {
			return nil, err
		}
	} else {
		targetID, perr := uuid.Parse(against)
		if perr != nil {
			return nil, ErrSnapshotBadReason
		}
		againstSnap, err = s.loadSnapshot(ctx, pid, store.UUID{UUID: targetID})
		if err != nil {
			return nil, err
		}
		right, err = s.snapshotRows(ctx, againstSnap.ID)
		if err != nil {
			return nil, err
		}
	}
	rightBySource := make(map[store.UUID]*snapshotFileRow, len(right))
	for i := range right {
		rightBySource[right[i].SourceID] = &right[i]
	}
	seen := make(map[store.UUID]bool, len(left))
	out := make([]fileChange, 0, len(left)+len(right))
	for i := range left {
		l := &left[i]
		seen[l.SourceID] = true
		change := fileChange{
			SourceID: l.SourceID.String(), FilePath: l.FilePath, SnapshotPath: l.FilePath,
			OldRevision: l.Revision, OldSize: l.SizeBytes,
			ContentType: l.ContentType, IsBinary: isBinaryExt(l.FilePath),
		}
		if r, ok := rightBySource[l.SourceID]; ok {
			change.AgainstPath = r.FilePath
			change.NewRevision = r.Revision
			change.NewSize = r.SizeBytes
			if r.FilePath != l.FilePath {
				change.FilePath = r.FilePath // 展示当前路径，改名不伪装成新增+删除
				change.Status = "modified"
			} else if r.VersionID == l.VersionID {
				change.Status = "unchanged"
			} else {
				change.Status = "modified"
			}
		} else {
			change.Status = "removed"
		}
		out = append(out, change)
	}
	for i := range right {
		r := &right[i]
		if seen[r.SourceID] {
			continue
		}
		out = append(out, fileChange{
			SourceID: r.SourceID.String(), FilePath: r.FilePath, AgainstPath: r.FilePath,
			Status: "added", ContentType: r.ContentType, IsBinary: isBinaryExt(r.FilePath),
			NewRevision: r.Revision, NewSize: r.SizeBytes,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].FilePath != out[j].FilePath {
			return out[i].FilePath < out[j].FilePath
		}
		return out[i].Status < out[j].Status
	})
	counts, err := s.changedCounts(ctx, pid, []store.UUID{snap.ID})
	if err != nil {
		return nil, err
	}
	resp := &snapshotFilesResponse{
		Snapshot: toSnapshotResponse(snap, counts[snap.ID]),
		Files:    out,
	}
	if againstSnap != nil {
		aCounts, err := s.changedCounts(ctx, pid, []store.UUID{againstSnap.ID})
		if err != nil {
			return nil, err
		}
		a := toSnapshotResponse(againstSnap, aCounts[againstSnap.ID])
		resp.Against = &a
	}
	return resp, nil
}

// versionContent 读取修订内容（文本走 LRU 缓存）。
func (s *FilesService) versionContent(ctx context.Context, ver *store.SourceVersion) ([]byte, error) {
	if cached, ok := s.cache.Get(ver.S3Key); ok {
		return []byte(cached), nil
	}
	content, err := s.Storage.Get(ctx, ver.S3Key)
	if err != nil {
		return nil, err
	}
	if len(content) <= diffMaxBytes && utf8.Valid(content) {
		s.cache.Add(ver.S3Key, string(content))
	}
	return content, nil
}

// SnapshotDiff 返回两侧文本；行级红绿由前端 Monaco 计算。
func (s *FilesService) SnapshotDiff(ctx context.Context, projectID, userID, snapshotID uuid.UUID,
	path, against string) (*snapshotDiffResponse, error) {
	if err := s.verifyVersionAccess(ctx, projectID, userID); err != nil {
		return nil, err
	}
	pid := store.UUID{UUID: projectID}
	snap, err := s.loadSnapshot(ctx, pid, store.UUID{UUID: snapshotID})
	if err != nil {
		return nil, err
	}
	// 左侧：版本内该路径的修订。路径只存在于目标侧时（新增或改名），
	// 先用目标侧身份回查版本内修订，保证改名文件按同一身份对比。
	leftVer, leftPath, err := s.resolveVersion(ctx, pid, snap.ID.String(), nil, path)
	if err != nil {
		return nil, err
	}
	var sourceID *store.UUID
	if leftVer != nil {
		sid := leftVer.SourceID
		sourceID = &sid
	} else {
		rv, _, rerr := s.resolveVersion(ctx, pid, against, nil, path)
		if rerr != nil {
			return nil, rerr
		}
		if rv != nil {
			sid := rv.SourceID
			sourceID = &sid
			leftVer, leftPath, err = s.resolveVersion(ctx, pid, snap.ID.String(), sourceID, path)
			if err != nil {
				return nil, err
			}
		}
	}
	rightVer, rightPath, err := s.resolveVersion(ctx, pid, against, sourceID, path)
	if err != nil {
		return nil, err
	}
	oldPath, newPath := leftPath, rightPath
	if oldPath == "" {
		oldPath = newPath
	}
	if newPath == "" {
		newPath = oldPath
	}
	resp := &snapshotDiffResponse{FilePath: newPath, IsBinary: isBinaryExt(newPath)}
	if leftVer != nil {
		resp.OldRevision = leftVer.Revision
		resp.OldSize = leftVer.SizeBytes
		resp.OldDownloadURL = fmt.Sprintf("/api/v1/projects/%s/version-snapshots/%s/raw?path=%s",
			pid.String(), snap.ID.String(), queryEscape(oldPath))
	}
	if rightVer != nil {
		resp.NewRevision = rightVer.Revision
		resp.NewSize = rightVer.SizeBytes
		if against == "current" {
			resp.NewDownloadURL = fmt.Sprintf("/api/v1/projects/%s/latex-files/%s?raw=true",
				pid.String(), queryEscape(rightPath))
		} else {
			resp.NewDownloadURL = fmt.Sprintf("/api/v1/projects/%s/version-snapshots/%s/raw?path=%s",
				pid.String(), against, queryEscape(rightPath))
		}
	}
	if resp.IsBinary {
		return resp, nil
	}
	if resp.OldSize > diffMaxBytes || resp.NewSize > diffMaxBytes {
		resp.TooLarge = true
		return resp, nil
	}
	if leftVer != nil {
		content, err := s.versionContent(ctx, leftVer)
		if err != nil {
			return nil, err
		}
		if !utf8.Valid(content) {
			resp.IsBinary = true
			return resp, nil
		}
		resp.OldText = string(content)
	}
	if rightVer != nil {
		content, err := s.versionContent(ctx, rightVer)
		if err != nil {
			return nil, err
		}
		if !utf8.Valid(content) {
			resp.IsBinary = true
			return resp, nil
		}
		resp.NewText = string(content)
	}
	return resp, nil
}

// SnapshotRaw 读取版本内某文件的原始字节（下载用）。
func (s *FilesService) SnapshotRaw(ctx context.Context, projectID, userID, snapshotID uuid.UUID,
	path string) ([]byte, string, string, error) {
	if err := s.verifyVersionAccess(ctx, projectID, userID); err != nil {
		return nil, "", "", err
	}
	pid := store.UUID{UUID: projectID}
	snap, err := s.loadSnapshot(ctx, pid, store.UUID{UUID: snapshotID})
	if err != nil {
		return nil, "", "", err
	}
	var rows []snapshotFileRow
	if err := s.DB.WithContext(ctx).Raw(`
		SELECT psf.source_id, psf.file_path, psf.content_type, psf.size_bytes,
		       sv.id AS version_id, sv.revision
		FROM project_snapshot_files psf
		JOIN source_versions sv ON sv.id = psf.source_version_id
		WHERE psf.snapshot_id = ? AND psf.file_path = ?
	`, snap.ID, path).Scan(&rows).Error; err != nil {
		return nil, "", "", err
	}
	if len(rows) == 0 {
		return nil, "", "", ErrSnapshotNotFound
	}
	var ver store.SourceVersion
	if err := s.DB.WithContext(ctx).Where("id = ?", rows[0].VersionID).First(&ver).Error; err != nil {
		return nil, "", "", err
	}
	content, err := s.versionContent(ctx, &ver)
	if err != nil {
		return nil, "", "", err
	}
	ctype := "application/octet-stream"
	if rows[0].ContentType != nil {
		ctype = *rows[0].ContentType
	}
	return content, ctype, path, nil
}

// pruneAutoSnapshotsTx 在创建事务内裁掉超量的同原因自动版本。
func (s *FilesService) pruneAutoSnapshotsTx(tx *gorm.DB, projectID store.UUID, reason string) error {
	max := s.Retention.AutoSnapshotMax
	if max <= 0 {
		return nil
	}
	var ids []store.UUID
	if err := tx.Raw(`
		SELECT id FROM project_snapshots
		WHERE project_id = ? AND kind = 'auto' AND reason = ?
		ORDER BY created_at DESC, id DESC
	`, projectID, reason).Scan(&ids).Error; err != nil {
		return err
	}
	if int64(len(ids)) <= max {
		return nil
	}
	return tx.Where("id IN ?", ids[max:]).Delete(&store.ProjectSnapshot{}).Error
}

// ── HTTP ──

func writeSnapshotError(c *gin.Context, err error) {
	var se *SnapshotError
	if errors.As(err, &se) {
		// data.reason 供前端映射到本地化文案，避免把服务端文案当契约。
		_ = httpapi.WriteEnvelope(c.Writer, se.Code, httpapi.Envelope{
			Code: se.Code, Data: gin.H{"reason": se.Reason}, Info: se.Info,
		})
		return
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		_ = httpapi.WriteEnvelope(c.Writer, 404, httpapi.Failure(404, "Not Found"))
		return
	}
	slog.Error("latex: version history request failed", "err", err)
	_ = httpapi.WriteEnvelope(c.Writer, 500, httpapi.Failure(500, "Internal server error"))
}

// MountVersionSnapshots 注册版本历史路由（owner-only）。
func MountVersionSnapshots(rg *gin.RouterGroup, authMw gin.HandlerFunc, s *FilesService) {
	g := rg.Group("/projects/:project_id/version-snapshots", authMw)

	pid := func(c *gin.Context) uuid.UUID {
		id, _ := uuid.Parse(c.Param("project_id"))
		return id
	}
	uid := func(c *gin.Context) uuid.UUID { return auth.CurrentUser(c).ID.UUID }

	// GET /version-snapshots?limit=&before=
	g.GET("", func(c *gin.Context) {
		limit := 50
		if v := c.Query("limit"); v != "" {
			if n, err := strconv.Atoi(v); err == nil {
				limit = n
			}
		}
		var before *time.Time
		if v := c.Query("before"); v != "" {
			if t, err := time.Parse(time.RFC3339, v); err == nil {
				before = &t
			}
		}
		items, next, err := s.ListSnapshots(c.Request.Context(), pid(c), uid(c), limit, before)
		if err != nil {
			writeSnapshotError(c, err)
			return
		}
		var nextStr *string
		if next != nil {
			v := next.UTC().Format(time.RFC3339)
			nextStr = &v
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(gin.H{
			"items": items, "next_cursor": nextStr,
		}, ""))
	})

	// POST /version-snapshots  手动版本
	g.POST("", func(c *gin.Context) {
		var req struct {
			Name string `json:"name"`
			Note string `json:"note"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		snap, err := s.CreateSnapshot(c.Request.Context(), pid(c), uid(c),
			req.Name, req.Note, SnapshotKindManual, "")
		if err != nil {
			writeSnapshotError(c, err)
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(snap, ""))
	})

	// POST /version-snapshots/auto  自动版本（静态路由优先于 :snapshot_id）
	g.POST("/auto", func(c *gin.Context) {
		var req struct {
			Reason string `json:"reason"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		if req.Reason != ReasonSyncImport && req.Reason != ReasonImport {
			writeSnapshotError(c, ErrSnapshotBadReason)
			return
		}
		snap, err := s.CreateSnapshot(c.Request.Context(), pid(c), uid(c),
			"", "", SnapshotKindAuto, req.Reason)
		if err != nil {
			writeSnapshotError(c, err)
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(snap, ""))
	})

	// DELETE /version-snapshots/:snapshot_id  仅手动版本
	g.DELETE("/:snapshot_id", func(c *gin.Context) {
		sid, err := uuid.Parse(c.Param("snapshot_id"))
		if err != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		if err := s.DeleteSnapshot(c.Request.Context(), pid(c), uid(c), sid); err != nil {
			writeSnapshotError(c, err)
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(gin.H{"deleted": true}, ""))
	})

	// GET /version-snapshots/:snapshot_id/files?against=current|<id>
	g.GET("/:snapshot_id/files", func(c *gin.Context) {
		sid, err := uuid.Parse(c.Param("snapshot_id"))
		if err != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		against := c.DefaultQuery("against", "current")
		resp, err := s.SnapshotFiles(c.Request.Context(), pid(c), uid(c), sid, against)
		if err != nil {
			writeSnapshotError(c, err)
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(resp, ""))
	})

	// GET /version-snapshots/:snapshot_id/diff?path=&against=
	g.GET("/:snapshot_id/diff", func(c *gin.Context) {
		sid, err := uuid.Parse(c.Param("snapshot_id"))
		if err != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		path := c.Query("path")
		if path == "" {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		against := c.DefaultQuery("against", "current")
		resp, err := s.SnapshotDiff(c.Request.Context(), pid(c), uid(c), sid, path, against)
		if err != nil {
			writeSnapshotError(c, err)
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(resp, ""))
	})

	// POST /version-snapshots/:snapshot_id/restore  单文件或整项目恢复
	g.POST("/:snapshot_id/restore", func(c *gin.Context) {
		sid, err := uuid.Parse(c.Param("snapshot_id"))
		if err != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		var req struct {
			Mode     string `json:"mode"`
			FilePath string `json:"file_path"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		resp, err := s.RestoreSnapshot(c.Request.Context(), pid(c), uid(c), sid, req.Mode, req.FilePath)
		if err != nil {
			writeSnapshotError(c, err)
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(resp, ""))
	})

	// GET /version-snapshots/:snapshot_id/raw?path=  下载版本内文件
	g.GET("/:snapshot_id/raw", func(c *gin.Context) {
		sid, err := uuid.Parse(c.Param("snapshot_id"))
		if err != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		path := c.Query("path")
		if path == "" {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		content, ctype, filename, err := s.SnapshotRaw(c.Request.Context(), pid(c), uid(c), sid, path)
		if err != nil {
			writeSnapshotError(c, err)
			return
		}
		c.Header("Content-Type", ctype)
		c.Header("Content-Disposition",
			fmt.Sprintf("inline; filename=\"%s\"; filename*=UTF-8''%s", queryEscape(filename), queryEscape(filename)))
		c.Status(200)
		_, _ = c.Writer.Write(content)
	})
}
