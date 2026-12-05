// 本文件：LaTeX 源文件的不可变修订（复用 project_sources / source_versions）。
// 约定：每次保存 = 新建一条修订并推进 current_revision，绝不原地覆盖对象；
// 存量文件惰性回填（把现有 s3_key 登记为 revision 1，只登记不复制）。
package latex

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// errRevisionRace 表示并发写入抢先推进了指针；调用方重读后重试。
var errRevisionRace = errors.New("revision race")

// objectKey 内容寻址对象键：同一内容在项目内只存一份，永不复用旧 key 覆盖写。
func objectKey(projectID uuid.UUID, sha string) string {
	return "latex-file-objects/" + projectID.String() + "/" + sha
}

func contentSHA256(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

// ensureFileSource 在事务内为存量文件惰性回填 revision 1。
// 并发由 latex_files.source_id 的 UPDATE ... WHERE source_id IS NULL 抢占：
// 抢输的一方整个事务回滚，重读后走已有来源。
//
// 旧对象读不到时如实登记空 sha256（内容未知），不伪造哈希。
func (s *FilesService) ensureFileSource(ctx context.Context, tx *gorm.DB, f *store.LatexFile, createdBy *store.UUID) error {
	if f.SourceID != nil {
		return nil
	}
	src := store.ProjectSource{ProjectID: f.ProjectID, Kind: "latex", CurrentRevision: 1}
	if err := tx.Create(&src).Error; err != nil {
		return err
	}
	key := ""
	if f.S3Key != nil {
		key = *f.S3Key
	}
	sha, size := "", f.SizeBytes
	if key != "" {
		if content, err := s.Storage.Get(ctx, key); err == nil {
			sha = contentSHA256(content)
			size = int64(len(content))
		} else {
			slog.Warn("latex: backfill object unreadable; recording unknown content hash",
				"file", f.FilePath, "key", key, "err", err)
		}
	}
	ver := store.SourceVersion{
		SourceID: src.ID, Revision: 1, S3Key: key,
		ContentSHA256: sha, SizeBytes: size, CreatedBy: createdBy,
	}
	if err := tx.Create(&ver).Error; err != nil {
		return err
	}
	res := tx.Model(&store.LatexFile{}).Where("id = ? AND source_id IS NULL", f.ID).
		Update("source_id", src.ID)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return errRevisionRace
	}
	f.SourceID = &src.ID
	return nil
}

// currentVersion 返回来源当前指针指向的修订。
func (s *FilesService) currentVersion(ctx context.Context, sourceID store.UUID) (*store.SourceVersion, error) {
	var src store.ProjectSource
	if err := s.DB.WithContext(ctx).Where("id = ?", sourceID).First(&src).Error; err != nil {
		return nil, err
	}
	var ver store.SourceVersion
	if err := s.DB.WithContext(ctx).
		Where("source_id = ? AND revision = ?", sourceID, src.CurrentRevision).
		First(&ver).Error; err != nil {
		return nil, err
	}
	return &ver, nil
}

// currentRevisions 批量返回文件当前修订号（无来源的文件不在 map 中）。
func (s *FilesService) currentRevisions(ctx context.Context, files []store.LatexFile) map[store.UUID]int64 {
	ids := make([]store.UUID, 0, len(files))
	for i := range files {
		if files[i].SourceID != nil {
			ids = append(ids, *files[i].SourceID)
		}
	}
	out := make(map[store.UUID]int64, len(ids))
	if len(ids) == 0 {
		return out
	}
	var sources []store.ProjectSource
	if err := s.DB.WithContext(ctx).Where("id IN ?", ids).Find(&sources).Error; err != nil {
		return out
	}
	for i := range sources {
		out[sources[i].ID] = sources[i].CurrentRevision
	}
	return out
}

// publishRevision 在事务内新建修订并推进指针。
//
// 先 CAS 推进 current_revision（按旧值比较），抢到指针的一方才插入修订行，
// 避免并发写产生重复 revision；抢输方返回 errRevisionRace，由调用方重试。
// 恢复（PR-B）通过 restoredFrom 指向被恢复的修订，复用同一内容对象、不写 S3。
func publishRevision(ctx context.Context, tx *gorm.DB, sourceID store.UUID, key, sha string,
	size int64, createdBy *store.UUID, restoredFrom *store.UUID) (int64, error) {
	var src store.ProjectSource
	if err := tx.WithContext(ctx).Where("id = ?", sourceID).First(&src).Error; err != nil {
		return 0, err
	}
	next := src.CurrentRevision + 1
	res := tx.WithContext(ctx).Model(&store.ProjectSource{}).
		Where("id = ? AND current_revision = ?", sourceID, src.CurrentRevision).
		Update("current_revision", next)
	if res.Error != nil {
		return 0, res.Error
	}
	if res.RowsAffected != 1 {
		return 0, errRevisionRace
	}
	ver := store.SourceVersion{
		SourceID: sourceID, Revision: next, S3Key: key,
		ContentSHA256: sha, SizeBytes: size, CreatedBy: createdBy, RestoredFromID: restoredFrom,
	}
	if err := tx.WithContext(ctx).Create(&ver).Error; err != nil {
		return 0, err
	}
	return next, nil
}
