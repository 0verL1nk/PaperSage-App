// Package latex LaTeX 域：文件 CRUD、CLSI 编译、异步队列。
// 本文件：文件管理（契约 backend/services/latex/file_service.py + api/routes/latex_files.py）。
package latex

import (
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	lru "github.com/hashicorp/golang-lru/v2"
	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/dto"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/importreceipt"
	"github.com/0verL1nk/GraduateProject/server/internal/storage"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// 文本/二进制扩展集合（对齐 file_service.py）
// 与前端 project-import.ts 的 TEXT_FILE_EXTENSIONS 对齐：这些扩展名必须返回 JSON 信封，
// 否则浏览器编译 prepare 会把裸文本当信封解析失败（.cfg/.ist 模板即触发）。
var allowedExtensions = []string{
	".tex", ".bib", ".cls", ".sty", ".bst", ".txt", ".md", ".lof", ".lot", ".toc",
	".def", ".ist", ".fd", ".cfg", ".clo", ".bbx", ".cbx", ".lbx", ".mp",
}

var blockedExtensions = map[string]bool{".exe": true, ".dll": true, ".so": true, ".dylib": true}

var binaryExtensions = map[string]bool{
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".bmp": true, ".svg": true,
	".webp": true, ".pdf": true, ".zip": true, ".tar": true, ".gz": true, ".bz2": true,
	".ttf": true, ".otf": true, ".woff": true, ".woff2": true, ".eps": true, ".ps": true,
}

func hasExt(p string, exts []string) bool {
	lp := strings.ToLower(p)
	for _, e := range exts {
		if strings.HasSuffix(lp, e) {
			return true
		}
	}
	return false
}

func isBinaryExt(p string) bool {
	lp := strings.ToLower(p)
	for e := range binaryExtensions {
		if strings.HasSuffix(lp, e) {
			return true
		}
	}
	return false
}

// validatePath 校验并归一化路径（".." 禁止、blocked 扩展拒绝、去前导斜杠）。
func validatePath(p string) (string, error) {
	if strings.Contains(p, "..") {
		return "", fmt.Errorf("Path traversal is not allowed") //nolint:staticcheck // ST1005: 与 python 契约逐字节一致
	}
	normalized := strings.TrimLeft(p, "/")
	if i := strings.LastIndex(normalized, "."); i >= 0 {
		if blockedExtensions[strings.ToLower(normalized[i:])] {
			return "", fmt.Errorf("File type not allowed: %s", strings.ToLower(normalized[i:])) //nolint:staticcheck // ST1005: python 契约
		}
	}
	return normalized, nil
}

// VersionRetention 版本历史留存参数（bootstrap 从 env 注入；零值用默认）。
type VersionRetention struct {
	MaxRevisions    int64
	RetentionDays   int
	AutoSnapshotMax int64
	ManualMax       int64
	GCInterval      time.Duration
}

// FilesService LaTeX 文件管理（LRU 内容缓存 + S3 存储，全部注入）。
type FilesService struct {
	DB        *gorm.DB
	Storage   storage.Storage
	Retention VersionRetention
	// RequireExpectedRevision 为 true 时保存必须带 expected_revision（切换窗口）。
	RequireExpectedRevision bool
	cache                   *lru.Cache[string, string] // s3_key → text content
}

// NewFilesService wires the latex files domain（LRU 512 项，对齐 _MAX_CACHE_SIZE）。
func NewFilesService(db *gorm.DB, stg storage.Storage) (*FilesService, error) {
	cache, err := lru.New[string, string](512)
	if err != nil {
		return nil, err
	}
	return &FilesService{
		DB: db, Storage: stg, cache: cache,
		Retention: VersionRetention{
			MaxRevisions: 200, RetentionDays: 30,
			AutoSnapshotMax: 20, ManualMax: 100, GCInterval: 6 * time.Hour,
		},
	}, nil
}

func (s *FilesService) verifyProjectAccess(ctx context.Context, projectID, userID uuid.UUID) error {
	var p store.Project
	err := s.DB.WithContext(ctx).
		Where("id = ? AND owner_id = ?",
			store.UUID{UUID: projectID}, store.UUID{UUID: userID}).First(&p).Error
	if err != nil {
		return fmt.Errorf("Project not found") //nolint:staticcheck // ST1005: python 契约
	}
	return nil
}

func (s *FilesService) findByPath(ctx context.Context, projectID uuid.UUID, filePath string) (*store.LatexFile, error) {
	var f store.LatexFile
	err := s.DB.WithContext(ctx).
		Where("project_id = ? AND file_path = ?", store.UUID{UUID: projectID}, filePath).
		First(&f).Error
	if err != nil {
		return nil, fmt.Errorf("File not found") //nolint:staticcheck // ST1005: python 契约文案
	}
	return &f, nil
}

// findOwnedFile 一次 JOIN 完成归属校验与取文件，热路径少一次串行查询。
// 未命中时补一次归属查询，保证 "Project not found" / "File not found" 两条
// 404 文案仍可区分（错误路径多一条查询无所谓）。
func (s *FilesService) findOwnedFile(ctx context.Context, projectID, userID uuid.UUID,
	filePath string) (*store.LatexFile, error) {
	var f store.LatexFile
	err := s.DB.WithContext(ctx).
		Model(&store.LatexFile{}).
		Select("latex_files.*").
		Joins("JOIN projects ON projects.id = latex_files.project_id").
		Where("latex_files.project_id = ? AND latex_files.file_path = ? AND projects.owner_id = ? AND projects.deleted_at IS NULL",
			store.UUID{UUID: projectID}, filePath, store.UUID{UUID: userID}).
		First(&f).Error
	if err == nil {
		return &f, nil
	}
	if verr := s.verifyProjectAccess(ctx, projectID, userID); verr != nil {
		return nil, verr
	}
	return nil, fmt.Errorf("File not found") //nolint:staticcheck // ST1005: python 契约文案
}

// ListFiles 列出项目全部文件（按 file_path 排序）。
func (s *FilesService) ListFiles(ctx context.Context, projectID, userID uuid.UUID) ([]store.LatexFile, error) {
	if err := s.verifyProjectAccess(ctx, projectID, userID); err != nil {
		return nil, err
	}
	var files []store.LatexFile
	_ = s.DB.WithContext(ctx).
		Where("project_id = ?", store.UUID{UUID: projectID}).
		Order("file_path").Find(&files).Error
	return files, nil
}

// GetFileRaw 返回原始字节、content-type 与当前修订号（文本走缓存）。
func (s *FilesService) GetFileRaw(ctx context.Context, projectID uuid.UUID, filePath string, userID uuid.UUID) ([]byte, string, int64, error) {
	f, err := s.findOwnedFile(ctx, projectID, userID, filePath)
	if err != nil {
		return nil, "", 0, err
	}
	s3Key := ""
	if f.S3Key != nil {
		s3Key = *f.S3Key
	}
	contentType := "application/octet-stream"
	if f.ContentType != nil {
		contentType = *f.ContentType
	}
	revision := s.fileRevision(ctx, f)
	if hasExt(filePath, allowedExtensions) {
		if cached, ok := s.cache.Get(s3Key); ok {
			return []byte(cached), contentType, revision, nil
		}
	}
	content, err := s.Storage.Get(ctx, s3Key)
	if err != nil {
		return nil, "", 0, err
	}
	if hasExt(filePath, allowedExtensions) {
		s.cache.Add(s3Key, string(content))
	}
	return content, contentType, revision, nil
}

// CreateFileBinary 创建文本或二进制文件。
func (s *FilesService) CreateFileBinary(ctx context.Context, projectID uuid.UUID, p string, content []byte, contentType string, userID uuid.UUID) (*store.LatexFile, error) {
	if err := s.verifyProjectAccess(ctx, projectID, userID); err != nil {
		return nil, err
	}
	validated, err := validatePath(p)
	if err != nil {
		return nil, err
	}
	if _, err := s.findByPath(ctx, projectID, validated); err == nil {
		return nil, fmt.Errorf("File already exists: %s", validated) //nolint:staticcheck // ST1005: python 契约文案
	}

	sum := md5.Sum(content)
	hash := hex.EncodeToString(sum[:])
	// 内容寻址：同一内容在项目内只存一份；对象不可变，永不复用旧 key 覆盖写。
	s3Key := objectKey(projectID, contentSHA256(content))
	if err := s.Storage.Put(ctx, s3Key, content); err != nil {
		return nil, err
	}
	if strings.Contains(contentType, "text") {
		s.cache.Add(s3Key, string(content))
	}

	if contentType == "" {
		contentType = "application/octet-stream"
	}
	createdBy := store.UUID{UUID: userID}
	f := store.LatexFile{
		ProjectID:   store.UUID{UUID: projectID},
		FilePath:    validated,
		ContentType: &contentType,
		SizeBytes:   int64(len(content)),
		ContentHash: &hash,
		S3Key:       &s3Key,
		LastSavedAt: nowUTC(),
	}
	err = s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&f).Error; err != nil {
			return err
		}
		src := store.ProjectSource{ProjectID: store.UUID{UUID: projectID}, Kind: "latex", CurrentRevision: 1}
		if err := tx.Create(&src).Error; err != nil {
			return err
		}
		ver := store.SourceVersion{
			SourceID: src.ID, Revision: 1, S3Key: s3Key,
			ContentSHA256: contentSHA256(content), SizeBytes: int64(len(content)), CreatedBy: &createdBy,
		}
		if err := tx.Create(&ver).Error; err != nil {
			return err
		}
		if err := tx.Model(&store.LatexFile{}).Where("id = ?", f.ID).
			Update("source_id", src.ID).Error; err != nil {
			return err
		}
		f.SourceID = &src.ID
		return nil
	})
	if err != nil {
		// 内容寻址对象可能被同内容文件共用，不能直接删；无引用时入队回收。
		s.enqueueObjectCleanupIfUnreferenced(ctx, store.UUID{UUID: projectID}, s3Key)
		return nil, err
	}
	return &f, nil
}

// CreateFileBinaryWithImport makes a browser import create replay-safe when a
// stable import key is supplied. A nil key preserves the normal create path.
func (s *FilesService) CreateFileBinaryWithImport(ctx context.Context, projectID uuid.UUID, p string, content []byte, contentType string, userID uuid.UUID, key *importreceipt.Key) (*store.LatexFile, error) {
	if key == nil {
		return s.CreateFileBinary(ctx, projectID, p, content, contentType, userID)
	}
	if err := s.verifyProjectAccess(ctx, projectID, userID); err != nil {
		return nil, err
	}
	validated, err := validatePath(p)
	if err != nil {
		return nil, err
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	contentDigest := sha256.Sum256(content)
	fingerprint, err := importreceipt.Fingerprint(struct {
		ProjectID   uuid.UUID
		Path        string
		ContentType string
		ContentSHA  string
	}{ProjectID: projectID, Path: validated, ContentType: contentType, ContentSHA: hex.EncodeToString(contentDigest[:])})
	if err != nil {
		return nil, err
	}
	md5Digest := md5.Sum(content)
	contentHash := hex.EncodeToString(md5Digest[:])
	s3Key := objectKey(projectID, contentSHA256(content))
	createdBy := store.UUID{UUID: userID}
	file := store.LatexFile{
		ProjectID: store.UUID{UUID: projectID}, FilePath: validated,
		ContentType: &contentType, SizeBytes: int64(len(content)), ContentHash: &contentHash,
		S3Key: &s3Key, LastSavedAt: nowUTC(),
	}
	file.ID = store.MustNewUUID()
	objectWritten := false
	err = s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		resourceID, replay, err := importreceipt.Claim(tx, store.UUID{UUID: userID}, *key, "latex_file", fingerprint, file.ID)
		if err != nil {
			return err
		}
		if replay {
			file.ID = resourceID
			return tx.Where("id = ? AND project_id = ?", file.ID, store.UUID{UUID: projectID}).First(&file).Error
		}
		var existing int64
		if err := tx.Model(&store.LatexFile{}).Where("project_id = ? AND file_path = ?", store.UUID{UUID: projectID}, validated).Count(&existing).Error; err != nil {
			return err
		}
		if existing > 0 {
			return fmt.Errorf("file already exists: %s", validated)
		}
		if err := s.Storage.Put(ctx, s3Key, content); err != nil {
			return err
		}
		objectWritten = true
		if err := tx.Create(&file).Error; err != nil {
			return err
		}
		src := store.ProjectSource{ProjectID: store.UUID{UUID: projectID}, Kind: "latex", CurrentRevision: 1}
		if err := tx.Create(&src).Error; err != nil {
			return err
		}
		ver := store.SourceVersion{
			SourceID: src.ID, Revision: 1, S3Key: s3Key,
			ContentSHA256: contentSHA256(content), SizeBytes: int64(len(content)), CreatedBy: &createdBy,
		}
		if err := tx.Create(&ver).Error; err != nil {
			return err
		}
		if err := tx.Model(&store.LatexFile{}).Where("id = ?", file.ID).
			Update("source_id", src.ID).Error; err != nil {
			return err
		}
		file.SourceID = &src.ID
		return nil
	})
	if err != nil {
		if objectWritten {
			// 对象按内容共享，不能直接删；无引用时入队回收。
			s.enqueueObjectCleanupIfUnreferenced(ctx, store.UUID{UUID: projectID}, s3Key)
		}
		return nil, err
	}
	if strings.Contains(contentType, "text") {
		s.cache.Add(s3Key, string(content))
	}
	return &file, nil
}

// CreateFile 创建文本文件（content_type=text/plain）。
func (s *FilesService) CreateFile(ctx context.Context, projectID uuid.UUID, p, content string, userID uuid.UUID) (*store.LatexFile, error) {
	return s.CreateFileBinary(ctx, projectID, p, []byte(content), "text/plain", userID)
}

func (s *FilesService) CreateFileWithImport(ctx context.Context, projectID uuid.UUID, p, content string, userID uuid.UUID, key *importreceipt.Key) (*store.LatexFile, error) {
	return s.CreateFileBinaryWithImport(ctx, projectID, p, []byte(content), "text/plain", userID, key)
}

// UpdateFile 保存内容：每次保存 = 新建一条不可变修订并推进指针，
// 绝不原地覆盖对象（旧稿永远可读）。内容与当前修订相同则直接返回。
func (s *FilesService) UpdateFile(ctx context.Context, projectID uuid.UUID, filePath, content string, userID uuid.UUID) (*store.LatexFile, error) {
	return s.updateFile(ctx, projectID, filePath, content, userID, nil)
}

// UpdateFileExpecting 在保存时校验客户端看到的修订号：
// 不匹配返回 409，由前端保留输入并提示重新加载，绝不静默覆盖。
func (s *FilesService) UpdateFileExpecting(ctx context.Context, projectID uuid.UUID, filePath, content string,
	userID uuid.UUID, expected *int64) (*store.LatexFile, error) {
	return s.updateFile(ctx, projectID, filePath, content, userID, expected)
}

// UpdateFileRecord 复用调用方已读出的文件记录（归属已校验），跳过 verify + find
// 两次串行查询；写入语义与 UpdateFile 完全一致（新修订、不原地覆盖）。
// 记录里的 content_hash 读到时即写入基准：若读-改-写之间被别人推进过修订，
// 事务内比对失败返回 ErrRevisionConflict，绝不拿旧基准覆盖新稿。
func (s *FilesService) UpdateFileRecord(ctx context.Context, f *store.LatexFile, content string,
	userID uuid.UUID) (*store.LatexFile, error) {
	return s.updateFileWith(ctx, f.ProjectID.UUID, f.FilePath, content, userID, nil, f)
}

func (s *FilesService) updateFile(ctx context.Context, projectID uuid.UUID, filePath, content string,
	userID uuid.UUID, expected *int64) (*store.LatexFile, error) {
	f, err := s.findOwnedFile(ctx, projectID, userID, filePath)
	if err != nil {
		return nil, err
	}
	return s.updateFileWith(ctx, projectID, filePath, content, userID, expected, f)
}

func (s *FilesService) updateFileWith(ctx context.Context, projectID uuid.UUID, filePath, content string,
	userID uuid.UUID, expected *int64, f *store.LatexFile) (*store.LatexFile, error) {
	if expected != nil {
		rev := int64(0)
		if f.SourceID != nil {
			rev = s.fileRevision(ctx, f)
		}
		if rev != *expected {
			return nil, ErrRevisionConflict
		}
	}
	contentBytes := []byte(content)
	sum := md5.Sum(contentBytes)
	newHash := hex.EncodeToString(sum[:])
	// PostgreSQL 的 CHAR 会补空格到列宽；不 trim 会把未变化的保存误判为变更。
	if f.ContentHash != nil && strings.TrimSpace(*f.ContentHash) == newHash {
		return f, nil // 内容未变，跳过
	}
	// 存量文件先惰性回填 revision 1（独立事务；并发回填由唯一约束仲裁）。
	// 事务内会重新读取文件行，这里不需要再取一次。
	if f.SourceID == nil {
		if err := s.backfillFileSource(ctx, f.ID, userID); err != nil {
			return nil, err
		}
		// 客户端看到的是未登记修订的存量文件（revision 0），回填后即为 revision 1：
		// 把基准换成 1，否则首次保存会被自己刚做的回填判成并发冲突。
		if expected != nil && *expected == 0 {
			one := int64(1)
			expected = &one
		}
	}

	sha := contentSHA256(contentBytes)
	s3Key := objectKey(projectID, sha)
	if err := s.Storage.Put(ctx, s3Key, contentBytes); err != nil {
		return nil, err
	}
	s.cache.Add(s3Key, content)
	now := nowUTC()
	createdBy := store.UUID{UUID: userID}

	var saved *store.LatexFile
	var err error
	for attempt := 0; attempt < 5; attempt++ {
		err = s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			var locked store.LatexFile
			if err := tx.Where("project_id = ? AND file_path = ?",
				store.UUID{UUID: projectID}, filePath).First(&locked).Error; err != nil {
				return fmt.Errorf("File not found") //nolint:staticcheck // ST1005: python 契约文案
			}
			if locked.SourceID == nil {
				return errRevisionRace // 回填发生在事务外，重试即可看到
			}
			// f 是本请求读到的记录：哈希已变说明读-改-写之间被别人覆盖，
			// 拿旧基准写回就是数据丢失（零额外查询的乐观锁）。
			if f.ContentHash != nil && (locked.ContentHash == nil ||
				strings.TrimSpace(*locked.ContentHash) != strings.TrimSpace(*f.ContentHash)) {
				return ErrRevisionConflict
			}
			var src store.ProjectSource
			if err := tx.Where("id = ?", *locked.SourceID).First(&src).Error; err != nil {
				return err
			}
			if expected != nil && src.CurrentRevision != *expected {
				return ErrRevisionConflict // 校验与写入之间被并发推进
			}
			var cur store.SourceVersion
			if err := tx.Where("source_id = ? AND revision = ?", *locked.SourceID, src.CurrentRevision).
				First(&cur).Error; err != nil {
				return err
			}
			if strings.TrimSpace(cur.ContentSHA256) == sha ||
				(locked.ContentHash != nil && strings.TrimSpace(*locked.ContentHash) == newHash) {
				saved = &locked // 内容未变：不新增修订
				return nil
			}
			if _, err := publishRevision(ctx, tx, *locked.SourceID, s3Key, sha,
				int64(len(contentBytes)), &createdBy, nil); err != nil {
				return err
			}
			if err := tx.Model(&store.LatexFile{}).Where("id = ?", locked.ID).
				Updates(map[string]any{
					"content_hash": newHash, "size_bytes": int64(len(contentBytes)),
					"s3_key": s3Key, "last_saved_at": now,
				}).Error; err != nil {
				return err
			}
			locked.ContentHash = &newHash
			locked.SizeBytes = int64(len(contentBytes))
			locked.S3Key = &s3Key
			locked.LastSavedAt = now
			saved = &locked
			return nil
		})
		if !errors.Is(err, errRevisionRace) {
			break
		}
	}
	if err != nil {
		return nil, err
	}
	return saved, nil
}

// backfillFileSource 独立事务惰性回填 revision 1；并发抢输时整事务回滚后重试。
func (s *FilesService) backfillFileSource(ctx context.Context, fileID store.UUID, userID uuid.UUID) error {
	createdBy := store.UUID{UUID: userID}
	for attempt := 0; attempt < 5; attempt++ {
		err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			var f store.LatexFile
			if err := tx.Where("id = ?", fileID).First(&f).Error; err != nil {
				return err
			}
			return s.ensureFileSource(ctx, tx, &f, &createdBy)
		})
		if !errors.Is(err, errRevisionRace) {
			return err
		}
	}
	return errRevisionRace
}

// DeleteFile 软删文件记录；对象与历史修订保留，供版本对比与恢复读取。
// 对象只由 GC 在确认无任何修订引用后回收。
func (s *FilesService) DeleteFile(ctx context.Context, projectID uuid.UUID, filePath string, userID uuid.UUID) error {
	if err := s.verifyProjectAccess(ctx, projectID, userID); err != nil {
		return err
	}
	f, err := s.findByPath(ctx, projectID, filePath)
	if err != nil {
		return err
	}
	if f.SourceID == nil {
		// 删除前先登记 revision 1，否则文件历史从此不可考。
		if err := s.backfillFileSource(ctx, f.ID, userID); err != nil {
			return err
		}
	}
	return s.DB.WithContext(ctx).Delete(f).Error
}

// RenameFile 改路径（S3 对象不动）。
func (s *FilesService) RenameFile(ctx context.Context, projectID uuid.UUID, oldPath, newPath string, userID uuid.UUID) (*store.LatexFile, error) {
	if err := s.verifyProjectAccess(ctx, projectID, userID); err != nil {
		return nil, err
	}
	f, err := s.findByPath(ctx, projectID, oldPath)
	if err != nil {
		return nil, err
	}
	if _, err := s.findByPath(ctx, projectID, newPath); err == nil {
		return nil, fmt.Errorf("A file with that path already exists") //nolint:staticcheck // ST1005: python 契约文案
	}
	f.FilePath = newPath
	if err := s.DB.WithContext(ctx).Model(&store.LatexFile{}).Where("id = ?", f.ID).
		Update("file_path", newPath).Error; err != nil {
		return nil, err
	}
	return f, nil
}

// MoveFile 移动到目录（保留文件名）。
func (s *FilesService) MoveFile(ctx context.Context, projectID uuid.UUID, oldPath, newDir string, userID uuid.UUID) (*store.LatexFile, error) {
	filename := oldPath
	if i := strings.LastIndex(oldPath, "/"); i >= 0 {
		filename = oldPath[i+1:]
	}
	newPath := filename
	if newDir != "" {
		newPath = newDir + "/" + filename
	}
	return s.RenameFile(ctx, projectID, oldPath, newPath, userID)
}

func filesWithPrefix(ctx context.Context, db *gorm.DB, projectID uuid.UUID, prefix string) []store.LatexFile {
	var files []store.LatexFile
	_ = db.WithContext(ctx).
		Where("project_id = ? AND file_path LIKE ?", store.UUID{UUID: projectID}, prefix+"%").
		Find(&files).Error
	return files
}

// RenameFolder 前缀替换式改目录名。
func (s *FilesService) RenameFolder(ctx context.Context, projectID uuid.UUID, oldFolder, newFolder string, userID uuid.UUID) (int, error) {
	if err := s.verifyProjectAccess(ctx, projectID, userID); err != nil {
		return 0, err
	}
	oldPrefix := strings.TrimRight(oldFolder, "/") + "/"
	newPrefix := strings.TrimRight(newFolder, "/") + "/"

	if collision := filesWithPrefix(ctx, s.DB, projectID, newPrefix); len(collision) > 0 {
		return 0, &ContractError{Message: "A folder with that name already exists"}
	}
	files := filesWithPrefix(ctx, s.DB, projectID, oldPrefix)
	for i := range files {
		f := &files[i]
		if f.S3Key != nil {
			s.cache.Remove(*f.S3Key)
		}
		newPath := newPrefix + f.FilePath[len(oldPrefix):]
		_ = s.DB.WithContext(ctx).Model(&store.LatexFile{}).Where("id = ?", f.ID).
			Update("file_path", newPath).Error
		f.FilePath = newPath
	}
	return len(files), nil
}

// DeleteFolder 递归删除目录下全部文件。
func (s *FilesService) DeleteFolder(ctx context.Context, projectID uuid.UUID, folderPath string, userID uuid.UUID) (int, error) {
	if err := s.verifyProjectAccess(ctx, projectID, userID); err != nil {
		return 0, err
	}
	prefix := strings.TrimRight(folderPath, "/") + "/"
	files := filesWithPrefix(ctx, s.DB, projectID, prefix)
	for i := range files {
		f := &files[i]
		if f.SourceID == nil {
			if err := s.backfillFileSource(ctx, f.ID, userID); err != nil {
				return 0, err
			}
		}
		_ = s.DB.WithContext(ctx).Delete(f).Error
	}
	return len(files), nil
}

// LoadTextContents 载入全部文本文件（并行 + LRU；编译用）。
// 任一文件读取失败即返回错误：不完整输入不能当作成功编译。
func (s *FilesService) LoadTextContents(ctx context.Context, projectID uuid.UUID, concurrency int) ([][2]string, error) {
	var files []store.LatexFile
	_ = s.DB.WithContext(ctx).Where("project_id = ?", store.UUID{UUID: projectID}).Find(&files).Error
	text := make([]store.LatexFile, 0, len(files))
	for _, f := range files {
		if !isBinaryExt(f.FilePath) {
			text = append(text, f)
		}
	}
	return s.parallelLoad(ctx, text, concurrency)
}

// GetBinaryFileKeys 返回二进制文件 (path, s3_key) 列表（编译用）。
func (s *FilesService) GetBinaryFileKeys(ctx context.Context, projectID uuid.UUID) [][2]string {
	var files []store.LatexFile
	_ = s.DB.WithContext(ctx).Where("project_id = ?", store.UUID{UUID: projectID}).Find(&files).Error
	out := [][2]string{}
	for _, f := range files {
		if isBinaryExt(f.FilePath) {
			key := ""
			if f.S3Key != nil {
				key = *f.S3Key
			}
			out = append(out, [2]string{f.FilePath, key})
		}
	}
	return out
}

func (s *FilesService) parallelLoad(ctx context.Context, files []store.LatexFile, concurrency int) ([][2]string, error) {
	if concurrency <= 0 {
		concurrency = 8
	}
	var (
		mu       sync.Mutex
		pairs    [][2]string
		firstErr error
		wg       sync.WaitGroup
	)
	sem := make(chan struct{}, concurrency)
	for i := range files {
		f := files[i]
		key := ""
		if f.S3Key != nil {
			key = *f.S3Key
		}
		if cached, ok := s.cache.Get(key); ok {
			pairs = append(pairs, [2]string{f.FilePath, cached})
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			content, err := s.Storage.Get(ctx, key)
			if err != nil {
				slog.Error("failed to load latex file", "path", f.FilePath, "key", key, "error", err)
				mu.Lock()
				if firstErr == nil {
					firstErr = fmt.Errorf("load %s: %w", f.FilePath, err)
				}
				mu.Unlock()
				return
			}
			decoded := string(content)
			s.cache.Add(key, decoded)
			mu.Lock()
			pairs = append(pairs, [2]string{f.FilePath, decoded})
			mu.Unlock()
		}()
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	sort.Slice(pairs, func(i, j int) bool { return pairs[i][0] < pairs[j][0] })
	return pairs, nil
}

// ── 响应 DTO ──

type fileResponse struct {
	ID          uuid.UUID     `json:"id"`
	FilePath    string        `json:"file_path"`
	ContentType *string       `json:"content_type"`
	SizeBytes   int64         `json:"size_bytes"`
	Revision    int64         `json:"revision"`
	LastSavedAt *dto.JSONTime `json:"last_saved_at"`
	CreatedAt   dto.JSONTime  `json:"created_at"`
	UpdatedAt   dto.JSONTime  `json:"updated_at"`
}

func toFileResponse(f *store.LatexFile, revision int64) fileResponse {
	r := fileResponse{
		ID: f.ID.UUID, FilePath: f.FilePath, ContentType: f.ContentType,
		SizeBytes: f.SizeBytes, Revision: revision,
		CreatedAt: dto.JSONTime{Time: f.CreatedAt},
		UpdatedAt: dto.JSONTime{Time: f.UpdatedAt},
	}
	if f.LastSavedAt != nil {
		r.LastSavedAt = &dto.JSONTime{Time: *f.LastSavedAt}
	}
	return r
}

// fileRevision 返回文件当前修订号（未版本化返回 0）。
func (s *FilesService) fileRevision(ctx context.Context, f *store.LatexFile) int64 {
	if f.SourceID == nil {
		return 0
	}
	var src store.ProjectSource
	if err := s.DB.WithContext(ctx).Where("id = ?", *f.SourceID).First(&src).Error; err != nil {
		return 0
	}
	return src.CurrentRevision
}

func revisionOf(f *store.LatexFile, revs map[store.UUID]int64) int64 {
	if f.SourceID == nil {
		return 0
	}
	return revs[*f.SourceID]
}

var (
	ErrRevisionConflict = &SnapshotError{Code: http.StatusConflict, Info: "稿件已在其他位置更新，请重新加载后再保存", Reason: "revision_conflict"}
	ErrRevisionRequired = &SnapshotError{Code: http.StatusPreconditionRequired, Info: "保存请求缺少版本信息，请刷新页面后重试", Reason: "revision_required"}
)

// ContractError 承载与 Python 响应逐字节一致的错误文案。
// 已知错误类型化（而非裸 fmt.Errorf）是 Go 惯用法；文案属于边界层
// 响应数据，不走 error string 命名约定。
type ContractError struct{ Message string }

func (e *ContractError) Error() string { return e.Message }

func errText(code int, msg string) *httpapi.APIError { return &httpapi.APIError{Code: code, Info: msg} }

func writeLatexCreateError(c *gin.Context, err error) {
	if errors.Is(err, importreceipt.ErrConflict) || errors.Is(err, gorm.ErrRecordNotFound) {
		httpapi.WriteError(c.Writer, errText(http.StatusConflict, "Import key conflicts with existing content or resource"))
		return
	}
	httpapi.WriteError(c.Writer, errText(http.StatusBadRequest, err.Error()))
}

// MountFiles 注册 latex-files 路由（catch-all 内部分发，精确复刻 FastAPI 顺序匹配）。
func MountFiles(rg *gin.RouterGroup, authMw gin.HandlerFunc, s *FilesService) {
	g := rg.Group("/projects/:project_id/latex-files", authMw)

	projectID := func(c *gin.Context) uuid.UUID {
		id, _ := uuid.Parse(c.Param("project_id"))
		return id
	}
	uid := func(c *gin.Context) uuid.UUID { return auth.CurrentUser(c).ID.UUID }

	g.GET("", s.listHandler(projectID, uid))
	g.POST("", s.createHandler(projectID, uid))

	// FastAPI GET /{file_path:path}；尾斜杠请求转发到列表
	g.GET("/*fp", func(c *gin.Context) {
		fp := strings.TrimPrefix(c.Param("fp"), "/")
		if fp == "" {
			s.listHandler(projectID, uid)(c)
			return
		}
		content, ctype, revision, err := s.GetFileRaw(c.Request.Context(), projectID(c), fp, uid(c))
		if err != nil {
			httpapi.WriteError(c.Writer, errText(404, err.Error()))
			return
		}
		raw := c.Query("raw") == "true"
		if raw || !hasExt(fp, allowedExtensions) {
			filename := fp
			if i := strings.LastIndex(filename, "/"); i >= 0 {
				filename = filename[i+1:]
			}
			c.Header("Content-Type", ctype)
			c.Header("Content-Disposition",
				fmt.Sprintf("inline; filename=\"%s\"; filename*=UTF-8''%s", queryEscape(filename), queryEscape(filename)))
			c.Status(200)
			_, _ = c.Writer.Write(content)
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(gin.H{
			"path": fp, "content": string(content), "revision": revision,
		}, ""))
	})

	g.PUT("/*fp", func(c *gin.Context) {
		fp := strings.TrimPrefix(c.Param("fp"), "/")
		var req struct {
			Content          string `json:"content"`
			ExpectedRevision *int64 `json:"expected_revision"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		if req.ExpectedRevision == nil && s.RequireExpectedRevision {
			writeSnapshotError(c, ErrRevisionRequired)
			return
		}
		f, err := s.UpdateFileExpecting(c.Request.Context(), projectID(c), fp, req.Content, uid(c), req.ExpectedRevision)
		if err != nil {
			var se *SnapshotError
			if errors.As(err, &se) {
				writeSnapshotError(c, se)
				return
			}
			httpapi.WriteError(c.Writer, errText(404, err.Error()))
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(
			toFileResponse(f, s.fileRevision(c.Request.Context(), f)), ""))
	})

	// POST 内部分发：/folder/rename、{path}/rename、{path}/move（对齐 FastAPI 注册顺序）
	g.POST("/*fp", func(c *gin.Context) {
		fp := strings.TrimPrefix(c.Param("fp"), "/")
		pid := projectID(c)

		if fp == "" { // 尾斜杠请求转发到创建
			s.createHandler(projectID, uid)(c)
			return
		}
		switch {
		case fp == "folder/rename":
			var req struct {
				FolderPath string `json:"folder_path"`
				NewFolder  string `json:"new_folder"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				httpapi.WriteError(c.Writer, httpapi.ErrValidation)
				return
			}
			n, err := s.RenameFolder(c.Request.Context(), pid, req.FolderPath, req.NewFolder, uid(c))
			if err != nil {
				httpapi.WriteError(c.Writer, errText(400, err.Error()))
				return
			}
			_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(gin.H{
				"renamed_count": n, "old_folder": req.FolderPath, "new_folder": req.NewFolder,
			}, ""))
		case strings.HasSuffix(fp, "/rename"):
			oldPath := strings.TrimSuffix(fp, "/rename")
			var req struct {
				NewPath string `json:"new_path"`
			}
			if err := c.ShouldBindJSON(&req); err != nil || req.NewPath == "" {
				httpapi.WriteError(c.Writer, httpapi.ErrValidation)
				return
			}
			f, err := s.RenameFile(c.Request.Context(), pid, oldPath, req.NewPath, uid(c))
			if err != nil {
				httpapi.WriteError(c.Writer, errText(400, err.Error()))
				return
			}
			_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(
				toFileResponse(f, s.fileRevision(c.Request.Context(), f)), ""))
		case strings.HasSuffix(fp, "/move"):
			oldPath := strings.TrimSuffix(fp, "/move")
			var req struct {
				NewDir string `json:"new_dir"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				httpapi.WriteError(c.Writer, httpapi.ErrValidation)
				return
			}
			f, err := s.MoveFile(c.Request.Context(), pid, oldPath, req.NewDir, uid(c))
			if err != nil {
				httpapi.WriteError(c.Writer, errText(400, err.Error()))
				return
			}
			_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(
				toFileResponse(f, s.fileRevision(c.Request.Context(), f)), ""))
		default:
			httpapi.WriteError(c.Writer, errText(404, "Not Found"))
		}
	})

	// DELETE 内部分发：/folder（JSON body）或文件
	g.DELETE("/*fp", func(c *gin.Context) {
		fp := strings.TrimPrefix(c.Param("fp"), "/")
		pid := projectID(c)

		if fp == "folder" {
			var req struct {
				FolderPath string `json:"folder_path"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				httpapi.WriteError(c.Writer, httpapi.ErrValidation)
				return
			}
			folderPath := strings.TrimRight(req.FolderPath, "/")
			n, err := s.DeleteFolder(c.Request.Context(), pid, folderPath, uid(c))
			if err != nil {
				httpapi.WriteError(c.Writer, errText(404, err.Error()))
				return
			}
			_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(gin.H{
				"deleted_count": n, "folder_path": req.FolderPath,
			}, ""))
			return
		}
		if err := s.DeleteFile(c.Request.Context(), pid, fp, uid(c)); err != nil {
			httpapi.WriteError(c.Writer, errText(404, err.Error()))
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(gin.H{"deleted": true}, ""))
	})
}

// listHandler 列表（GET ""，尾斜杠时由 catch-all 转发）。
func (s *FilesService) listHandler(projectID, uid func(*gin.Context) uuid.UUID) gin.HandlerFunc {
	return func(c *gin.Context) {
		files, err := s.ListFiles(c.Request.Context(), projectID(c), uid(c))
		if err != nil {
			httpapi.WriteError(c.Writer, errText(404, err.Error()))
			return
		}
		revs := s.currentRevisions(c.Request.Context(), files)
		out := make([]fileResponse, 0, len(files))
		for i := range files {
			out = append(out, toFileResponse(&files[i], revisionOf(&files[i], revs)))
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(gin.H{"files": out}, ""))
	}
}

// createHandler 创建（JSON 文本或 multipart 二进制）。
func (s *FilesService) createHandler(projectID, uid func(*gin.Context) uuid.UUID) gin.HandlerFunc {
	return func(c *gin.Context) {
		pid := projectID(c)
		importKey, hasImportKey, keyErr := importreceipt.Parse(c.Request.Header)
		if keyErr != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		var key *importreceipt.Key
		if hasImportKey {
			key = &importKey
		}
		if strings.Contains(c.GetHeader("Content-Type"), "multipart/form-data") {
			fh, err := c.FormFile("file")
			if err != nil {
				httpapi.WriteError(c.Writer, errText(400, "No file provided in multipart"))
				return
			}
			p := c.PostForm("path")
			if p == "" {
				p = fh.Filename
			}
			if p == "" {
				p = "unnamed"
			}
			content, err := readAll(c, fh)
			if err != nil {
				httpapi.WriteError(c.Writer, errText(500, "Internal server error"))
				return
			}
			ct := fh.Header.Get("Content-Type")
			f, err := s.CreateFileBinaryWithImport(c.Request.Context(), pid, p, content, ct, uid(c), key)
			if err != nil {
				writeLatexCreateError(c, err)
				return
			}
			_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(
				toFileResponse(f, s.fileRevision(c.Request.Context(), f)), ""))
			return
		}
		var req struct {
			Path    string `json:"path"`
			Content string `json:"content"`
		}
		if err := c.ShouldBindJSON(&req); err != nil || req.Path == "" {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		f, err := s.CreateFileWithImport(c.Request.Context(), pid, req.Path, req.Content, uid(c), key)
		if err != nil {
			writeLatexCreateError(c, err)
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, 200, httpapi.Success(
			toFileResponse(f, s.fileRevision(c.Request.Context(), f)), ""))
	}
}
