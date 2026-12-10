package references

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/0verL1nk/GraduateProject/server/internal/citations"
	"github.com/0verL1nk/GraduateProject/server/internal/config"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/latex"
	"github.com/0verL1nk/GraduateProject/server/internal/sources"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
	"github.com/0verL1nk/GraduateProject/server/internal/testpdf"
	"github.com/0verL1nk/GraduateProject/server/internal/testutil"
)

// ── 纯函数：同步矩阵 ──

func entryFor(key, title string) BibEntry {
	e := BibEntry{Key: key, Type: "article", Fields: map[string]string{"title": title}}
	e.Raw = RenderEntry(e.Type, e.Key, e.Fields)
	return e
}

func refFor(key, title, syncHash, bibSyncHash string, deleted bool) store.ProjectReference {
	ref := store.ProjectReference{
		CiteKey: key, EntryType: "article", Title: title, TitleNorm: NormalizeTitle(title),
		IdentityHash: IdentityHash("", "", title, nil, nil),
		SyncHash:     syncHash, BibSyncHash: bibSyncHash,
	}
	ref.ID = store.UUID{UUID: uuid.New()}
	if deleted {
		ref.DeletedSeq = 1700000000000000
		ref.DeletedAt = store.SoftDeleteTime{NullTime: sql.NullTime{Time: time.Now(), Valid: true}}
	}
	return ref
}

func TestPlanSyncMatrix(t *testing.T) {
	title := "Deterministic Sync"
	entry := entryFor("smith2020", title)
	f := BibEntryHash(entry)
	// 身份由 title+year+首作者决定：只改期刊，才是「同一篇文献内容变了」。
	changed := entryFor("smith2020", title)
	changed.Fields["journal"] = "Other Journal"
	f2 := BibEntryHash(changed)
	renamed := entryFor("smith2020v2", title)

	cases := []struct {
		name      string
		entries   []BibEntry
		refs      []store.ProjectReference
		wantPull  string
		wantPush  string
		wantMerge string
	}{
		{"双方一致", []BibEntry{entry}, []store.ProjectReference{refFor("smith2020", title, f, f, false)}, ActionClean, ActionClean, ActionClean},
		{"仅文件变", []BibEntry{changed}, []store.ProjectReference{refFor("smith2020", title, f, f, false)}, ActionUpdate, ActionConflict, ActionUpdate},
		{"仅库变", []BibEntry{entry}, []store.ProjectReference{refFor("smith2020", title, f2, f, false)}, ActionSkip, ActionUpdate, ActionUpdate},
		{"双方都变", []BibEntry{changed}, []store.ProjectReference{refFor("smith2020", title, "bib-render-v1:db", "bib-render-v1:base", false)}, ActionConflict, ActionConflict, ActionConflict},
		{"文件新增", []BibEntry{entry}, nil, ActionCreate, ActionSkip, ActionCreate},
		{"文件有库已删", []BibEntry{entry}, []store.ProjectReference{refFor("smith2020", title, f, f, true)}, ActionRestore, ActionConflict, ActionConflict},
		{"库有文件已删", nil, []store.ProjectReference{refFor("smith2020", title, f, f, false)}, ActionDelete, ActionCreate, ActionConflict},
		{"库有但从未同步", nil, []store.ProjectReference{refFor("smith2020", title, f, "", false)}, ActionSkip, ActionCreate, ActionCreate},
		{"文件侧改名", []BibEntry{renamed}, []store.ProjectReference{refFor("smith2020", title, "x", "x", false)}, "renamed", "renamed", "renamed"},
		{"两侧都已删除", nil, []store.ProjectReference{refFor("smith2020", title, f, f, true)}, "", "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for strategy, want := range map[string]string{
				store.ReferenceSyncPull: tc.wantPull, store.ReferenceSyncPush: tc.wantPush, store.ReferenceSyncMerge: tc.wantMerge,
			} {
				actions, err := planSync(store.UUID{UUID: uuid.New()}, "refs.bib", strategy, tc.entries, tc.refs, nil)
				require.NoError(t, err, "%s/%s", tc.name, strategy)
				if want == "" {
					assert.Empty(t, actions)
					continue
				}
				if want == "renamed" {
					// 旧键（库有文件无）与新键（文件有库无）各占一条，新键必须要求显式改名。
					require.Len(t, actions, 2, "%s/%s", tc.name, strategy)
					assert.Equal(t, ActionConflict, actionOf(t, actions, "smith2020v2"), "%s/%s", tc.name, strategy)
					continue
				}
				require.Len(t, actions, 1, "%s/%s", tc.name, strategy)
				assert.Equal(t, want, actions[0].Action, "%s/%s", tc.name, strategy)
			}
		})
	}
}

func TestPlanSyncRenamedNeedsExplicitResolution(t *testing.T) {
	title := "Rename Me"
	entry := entryFor("newkey", title)
	ref := refFor("oldkey", title, "x", "x", false)

	unresolved, err := planSync(store.UUID{UUID: uuid.New()}, "refs.bib", store.ReferenceSyncMerge,
		[]BibEntry{entry}, []store.ProjectReference{ref}, nil)
	require.NoError(t, err)
	require.Len(t, unresolved, 2)
	assert.Equal(t, ActionConflict, actionOf(t, unresolved, "newkey"))

	actions, err := planSync(store.UUID{UUID: uuid.New()}, "refs.bib", store.ReferenceSyncMerge,
		[]BibEntry{entry}, []store.ProjectReference{ref}, map[string]string{"newkey": "rename_db_to_file"})
	require.NoError(t, err)
	renamed := actionFor2(t, actions, "newkey")
	assert.Equal(t, ActionUpdate, renamed.Action)
	require.NotNil(t, renamed.db)
	assert.Equal(t, "newkey", renamed.db.Ref.CiteKey)
}

func TestPlanSyncFatalCiteKeyConflict(t *testing.T) {
	entry := entryFor("smith2020", "File Title")
	ref := refFor("smith2020", "Database Title", "x", "x", false)
	_, err := planSync(store.UUID{UUID: uuid.New()}, "refs.bib", store.ReferenceSyncMerge, []BibEntry{entry}, []store.ProjectReference{ref}, nil)
	var de *dataError
	require.ErrorAs(t, err, &de)
	assert.Equal(t, 409, de.Status)
}

func TestPlanSyncDuplicateKeyInFile(t *testing.T) {
	a := entryFor("smith2020", "One")
	b := entryFor("smith2020", "Two")
	_, err := planSync(store.UUID{UUID: uuid.New()}, "refs.bib", store.ReferenceSyncMerge, []BibEntry{a, b}, nil, nil)
	var de *dataError
	require.ErrorAs(t, err, &de)
	assert.Equal(t, 409, de.Status)
}

func TestPlanTokenBindsBaseline(t *testing.T) {
	refs := []store.ProjectReference{refFor("k1", "T", "x", "x", false)}
	base := PlanBaseline{Op: "sync", Strategy: "merge", ParserVersion: BibParserVersion, BibPath: "refs.bib", FileRevision: 3, References: planReferences(refs)}
	token := PlanToken(base)
	assert.Equal(t, token, PlanToken(base), "同一基线必须得到同一 token")

	changedRefs := append([]store.ProjectReference{}, refs...)
	changedRefs[0].Revision++
	bumped := base
	bumped.References = planReferences(changedRefs)
	assert.NotEqual(t, token, PlanToken(bumped), "DB 变更必须让 token 失效")

	movedFile := base
	movedFile.FileRevision = 4
	assert.NotEqual(t, token, PlanToken(movedFile), "文件变更必须让 token 失效")

	assert.NotEqual(t, SnapshotHash(map[string]string{"title": "A"}), SnapshotHash(map[string]string{"title": "B"}))
}

// ── golden fixtures（与前端共用） ──

type goldenEntry struct {
	Key    string            `json:"key"`
	Type   string            `json:"type"`
	Fields map[string]string `json:"fields"`
	Line   int               `json:"line"`
	Broken bool              `json:"broken"`
}

type goldenFixture struct {
	File    string        `json:"file"`
	Bib     string        `json:"bib"`
	Entries []goldenEntry `json:"entries"`
}

func TestBibGoldenFixtures(t *testing.T) {
	paths, err := filepath.Glob(filepath.Join("testdata", "bib", "*.json"))
	require.NoError(t, err)
	require.NotEmpty(t, paths, "golden fixture 缺失")

	for _, path := range paths {
		raw, err := os.ReadFile(path)
		require.NoError(t, err)
		var fx goldenFixture
		require.NoError(t, json.Unmarshal(raw, &fx), path)

		t.Run(fx.File, func(t *testing.T) {
			parsed := ParseBibEntries(fx.File, fx.Bib)
			require.Len(t, parsed, len(fx.Entries), "条目数不一致")
			for i, want := range fx.Entries {
				got := parsed[i]
				assert.Equal(t, want.Key, got.Key, "key")
				assert.Equal(t, want.Type, got.Type, "type")
				assert.Equal(t, want.Line, got.Line, "line")
				assert.Equal(t, want.Broken, got.Broken, "broken")
				assert.Equal(t, want.Fields, got.Fields, "fields")
				if !got.Broken {
					// 渲染后再解析必须回到同一份字段（前端共用同一断言）。
					rendered := RenderEntry(got.Type, got.Key, got.Fields)
					again := ParseBibEntries(fx.File, rendered)
					require.Len(t, again, 1)
					assert.Equal(t, got.Key, again[0].Key)
					assert.Equal(t, got.Fields, again[0].Fields)
				}
			}
		})
	}
}

// ── service 级：导入/同步/权限 ──

type refFixture struct {
	svc   *Service
	db    *gorm.DB
	files *latex.FilesService
	owner store.UUID
	other store.UUID
	proj  store.UUID
}

func newRefFixture(t *testing.T) *refFixture {
	t.Helper()
	dsn := fmt.Sprintf("file:refs_test_%d_%d?mode=memory&cache=shared", os.Getpid(), time.Now().UnixNano())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(store.AllModels()...))

	mem := testutil.NewMemStorage()
	files, err := latex.NewFilesService(db, mem)
	require.NoError(t, err)
	cfg := &config.Settings{
		SecretKey: "test", CitationMetadataTimeout: 2 * time.Second,
		CitationAllowPrivateMetadata: true,
		CrossrefAPIBase:              "http://127.0.0.1:9",
		ArxivAPIBase:                 "http://127.0.0.1:9",
		ArxivAbsBase:                 "http://127.0.0.1:9",
	}
	svc := NewService(db, files, sources.NewService(db, mem), citations.NewService(cfg))

	fx := &refFixture{svc: svc, db: db, files: files}
	fx.owner = store.UUID{UUID: uuid.MustParse("11111111-1111-1111-1111-111111111111")}
	fx.other = store.UUID{UUID: uuid.MustParse("22222222-2222-2222-2222-222222222222")}
	require.NoError(t, db.Create(&store.User{Username: "refowner", PasswordHash: "x", BaseModel: store.BaseModel{ID: fx.owner}}).Error)
	require.NoError(t, db.Create(&store.User{Username: "refother", PasswordHash: "x", BaseModel: store.BaseModel{ID: fx.other}}).Error)
	fx.proj = store.UUID{UUID: uuid.MustParse("33333333-3333-3333-3333-333333333333")}
	require.NoError(t, db.Create(&store.Project{BaseModel: store.BaseModel{ID: fx.proj}, Name: "A", OwnerID: fx.owner}).Error)
	return fx
}

const fixtureBib = `@article{smith2020,
  author = {Smith, John},
  title = {Deterministic Sync},
  journal = {Journal of Testing},
  year = {2020}
}
`

func (fx *refFixture) writeBib(t *testing.T, content string) {
	t.Helper()
	_, _, _, err := fx.files.GetFileRaw(context.Background(), fx.proj.UUID, "refs.bib", fx.owner.UUID)
	if err == nil {
		_, err = fx.files.UpdateFile(context.Background(), fx.proj.UUID, "refs.bib", content, fx.owner.UUID)
		require.NoError(t, err)
		return
	}
	_, err = fx.files.CreateFile(context.Background(), fx.proj.UUID, "refs.bib", content, fx.owner.UUID)
	require.NoError(t, err)
}

func (fx *refFixture) bibContent(t *testing.T) string {
	t.Helper()
	raw, _, _, err := fx.files.GetFileRaw(context.Background(), fx.proj.UUID, "refs.bib", fx.owner.UUID)
	require.NoError(t, err)
	return string(raw)
}

func (fx *refFixture) countRefs(t *testing.T) int64 {
	t.Helper()
	var n int64
	require.NoError(t, fx.db.Unscoped().Model(&store.ProjectReference{}).Where("project_id = ?", fx.proj).Count(&n).Error)
	return n
}

func TestImportIdempotentAndPlanToken(t *testing.T) {
	fx := newRefFixture(t)
	fx.writeBib(t, fixtureBib)
	ctx := context.Background()

	preview, err := fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{Source: "bibtex", BibPath: "refs.bib", DryRun: true})
	require.NoError(t, err)
	require.NotEmpty(t, preview.PlanToken)
	assert.NotEmpty(t, preview.ParseHash)
	require.Len(t, preview.Entries, 1)
	assert.Equal(t, ActionCreate, preview.Entries[0].Action)

	// 缺 planToken → 400 plan_token_required
	_, err = fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{Source: "bibtex", BibPath: "refs.bib"})
	var de *dataError
	require.ErrorAs(t, err, &de)
	assert.Equal(t, 400, de.Status)
	assert.Equal(t, "plan_token_required", de.Data.(map[string]any)["code"])

	done, err := fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{Source: "bibtex", BibPath: "refs.bib", PlanToken: preview.PlanToken})
	require.NoError(t, err)
	assert.Equal(t, 1, done.Summary.Created)
	assert.Equal(t, int64(1), fx.countRefs(t))

	again, err := fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{Source: "bibtex", BibPath: "refs.bib", DryRun: true})
	require.NoError(t, err)
	require.Len(t, again.Entries, 1)
	assert.Equal(t, importActionUnchanged, again.Entries[0].Action)
	second, err := fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{Source: "bibtex", BibPath: "refs.bib", PlanToken: again.PlanToken})
	require.NoError(t, err)
	assert.Equal(t, 0, second.Summary.Created)
	assert.Equal(t, 1, second.Summary.Unchanged)
	assert.Equal(t, int64(1), fx.countRefs(t), "重复导入不得新增行")
}

func TestImportStalePlanTokenWritesNothing(t *testing.T) {
	fx := newRefFixture(t)
	fx.writeBib(t, fixtureBib)
	ctx := context.Background()

	preview, err := fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{Source: "bibtex", BibPath: "refs.bib", DryRun: true})
	require.NoError(t, err)

	// 预览后文件被改：旧 token 必须 409，且零写入。
	_, err = fx.files.UpdateFile(ctx, fx.proj.UUID, "refs.bib", fixtureBib+"@misc{extra2024,\n  title = {Extra}\n}\n", fx.owner.UUID)
	require.NoError(t, err)
	_, err = fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{Source: "bibtex", BibPath: "refs.bib", PlanToken: preview.PlanToken})
	var de *dataError
	require.ErrorAs(t, err, &de)
	assert.Equal(t, 409, de.Status)
	assert.Equal(t, "plan_stale", de.Data.(map[string]any)["code"])
	assert.Equal(t, int64(0), fx.countRefs(t), "过期 token 不得写入")
}

func TestImportDOICommitUsesSnapshotOnly(t *testing.T) {
	fx := newRefFixture(t)
	ctx := context.Background()
	year := 2020
	resolved := &resolvedReference{
		EntryType: "article", CiteKey: "smith2020", Title: "Snapshot Title",
		Authors: []Author{{Family: "Smith", Given: "John"}},
		Year:    &year, Venue: "Journal of Testing",
		Fields: map[string]string{"title": "Snapshot Title", "author": "Smith, John", "year": "2020", "journal": "Journal of Testing"},
	}
	hash := SnapshotHash(resolved)
	var de *dataError

	// 缺快照 → 400（不得先打上游再报错）
	_, err := fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{Source: "doi", Identifier: "10.1000/snapshot"})
	require.ErrorAs(t, err, &de)
	assert.Equal(t, 400, de.Status)

	preview, err := fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{
		Source: "doi", Identifier: "10.1000/snapshot", Resolved: resolved, SnapshotHash: hash, DryRun: true,
	})
	require.NoError(t, err, "预览使用快照，不应触达不可达的上游地址")
	require.NotEmpty(t, preview.PlanToken)

	done, err := fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{
		Source: "doi", Identifier: "10.1000/snapshot", Resolved: resolved,
		SnapshotHash: hash, PlanToken: preview.PlanToken,
	})
	require.NoError(t, err, "commit 只用快照，不请求上游")
	assert.Equal(t, 1, done.Summary.Created)

	// 篡改快照 → 409 且零写入
	tampered := *resolved
	tampered.Title = "Tampered"
	_, err = fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{
		Source: "doi", Identifier: "10.1000/other", Resolved: &tampered,
		SnapshotHash: hash, PlanToken: preview.PlanToken,
	})
	require.ErrorAs(t, err, &de)
	assert.Equal(t, 409, de.Status)
	assert.Equal(t, int64(1), fx.countRefs(t), "篡改快照不得写入")
}

func TestSyncCommitStaleTokenWritesNothing(t *testing.T) {
	fx := newRefFixture(t)
	fx.writeBib(t, fixtureBib)
	ctx := context.Background()

	preview, err := fx.svc.Sync(ctx, fx.owner, fx.proj, syncRequest{BibPath: "refs.bib", Strategy: store.ReferenceSyncMerge, DryRun: true})
	require.NoError(t, err)
	require.NotEmpty(t, preview.PlanToken)
	require.Len(t, preview.Actions, 1)
	assert.Equal(t, ActionCreate, preview.Actions[0].Action)

	// 缺 token → 400
	_, err = fx.svc.Sync(ctx, fx.owner, fx.proj, syncRequest{BibPath: "refs.bib", Strategy: store.ReferenceSyncMerge})
	var de *dataError
	require.ErrorAs(t, err, &de)
	assert.Equal(t, 400, de.Status)

	before := fx.bibContent(t)
	_, err = fx.files.UpdateFile(ctx, fx.proj.UUID, "refs.bib", before+"@misc{extra2024,\n  title = {Extra}\n}\n", fx.owner.UUID)
	require.NoError(t, err)
	changed := fx.bibContent(t)

	_, err = fx.svc.Sync(ctx, fx.owner, fx.proj, syncRequest{BibPath: "refs.bib", Strategy: store.ReferenceSyncMerge, PlanToken: preview.PlanToken})
	require.ErrorAs(t, err, &de)
	assert.Equal(t, 409, de.Status)
	assert.Equal(t, "plan_stale", de.Data.(map[string]any)["code"])
	assert.Equal(t, int64(0), fx.countRefs(t), "过期 token 不得写 DB")
	assert.Equal(t, changed, fx.bibContent(t), "过期 token 不得改文件")
}

func TestPermissionsUnified404(t *testing.T) {
	fx := newRefFixture(t)
	ctx := context.Background()
	refID := store.UUID{UUID: uuid.MustParse("66666666-6666-6666-6666-666666666666")}

	calls := []struct {
		name string
		call func() error
	}{
		{"List", func() error { _, err := fx.svc.List(ctx, fx.other, fx.proj, listQuery{}); return err }},
		{"Create", func() error { _, err := fx.svc.Create(ctx, fx.other, fx.proj, createRequest{Title: "T"}); return err }},
		{"Get", func() error { _, err := fx.svc.Get(ctx, fx.other, fx.proj, refID); return err }},
		{"Patch", func() error { _, err := fx.svc.Patch(ctx, fx.other, fx.proj, refID, patchRequest{}); return err }},
		{"Delete", func() error { return fx.svc.Delete(ctx, fx.other, fx.proj, refID, true) }},
		{"Restore", func() error { _, err := fx.svc.Restore(ctx, fx.other, fx.proj, refID); return err }},
		{"BindSource", func() error { _, err := fx.svc.BindSource(ctx, fx.other, fx.proj, refID, refID); return err }},
		{"UnbindSource", func() error { _, err := fx.svc.UnbindSource(ctx, fx.other, fx.proj, refID); return err }},
		{"Reindex", func() error { _, err := fx.svc.Reindex(ctx, fx.other, fx.proj, refID); return err }},
		{"Usage", func() error { _, err := fx.svc.Usage(ctx, fx.other, fx.proj, ""); return err }},
		{"Index", func() error { _, err := fx.svc.Index(ctx, fx.other, fx.proj); return err }},
		{"Import", func() error {
			_, err := fx.svc.Import(ctx, fx.other, fx.proj, importRequest{Source: "bibtex", BibPath: "refs.bib", DryRun: true})
			return err
		}},
		{"Sync", func() error {
			_, err := fx.svc.Sync(ctx, fx.other, fx.proj, syncRequest{BibPath: "refs.bib", DryRun: true})
			return err
		}},
	}
	for _, c := range calls {
		t.Run(c.name, func(t *testing.T) {
			err := c.call()
			var apiErr *httpapi.APIError
			require.ErrorAs(t, err, &apiErr, "%s 必须返回统一错误", c.name)
			assert.Equal(t, 404, apiErr.Code, "%s 只能 404，不能 403", c.name)
		})
	}
}

// addSource 建一个带当前版本的文档来源并把内容写入存储，返回来源 ID 与对象键。
func (fx *refFixture) addSource(t *testing.T, name, contentType string, data []byte) (store.UUID, string) {
	t.Helper()
	src := store.ProjectSource{ProjectID: fx.proj, Kind: "document", CurrentRevision: 1}
	require.NoError(t, fx.db.Create(&src).Error)
	key := "projects/" + fx.proj.String() + "/documents/" + store.MustNewUUID().String()
	require.NoError(t, fx.db.Create(&store.Document{
		Name: name, Type: contentType, Status: "uploaded", S3Key: key,
		ProjectID: fx.proj, OwnerID: fx.owner, SourceID: &src.ID,
		BaseModel: store.BaseModel{ID: store.MustNewUUID()},
	}).Error)
	require.NoError(t, fx.db.Create(&store.SourceVersion{
		SourceID: src.ID, Revision: 1, S3Key: key,
		ContentSHA256: strings.Repeat("a", 64), SizeBytes: int64(len(data)),
	}).Error)
	require.NoError(t, fx.svc.Sources.Storage.Put(context.Background(), key, data))
	return src.ID, key
}

func TestReindexIdempotentAndFailureState(t *testing.T) {
	fx := newRefFixture(t)
	ctx := context.Background()

	created, err := fx.svc.Create(ctx, fx.owner, fx.proj, createRequest{CiteKey: "evidence2024", Title: "Evidence Paper"})
	require.NoError(t, err)
	refID := store.UUID{UUID: uuid.MustParse(created.ID)}

	sourceID, key := fx.addSource(t, "paper.pdf", "application/pdf", []byte("not a pdf"))
	bound, err := fx.svc.BindSource(ctx, fx.owner, fx.proj, refID, sourceID)
	require.NoError(t, err)
	assert.Equal(t, "failed", bound.EvidenceStatus)
	assert.Equal(t, "extract_failed", bound.EvidenceErrorCode)

	// 重复 Reindex：失败态保持，抽取行只有一条（upsert，不逐次追加）。
	for i := 0; i < 2; i++ {
		again, err := fx.svc.Reindex(ctx, fx.owner, fx.proj, refID)
		require.NoError(t, err)
		assert.Equal(t, "failed", again.EvidenceStatus)
		assert.Equal(t, "extract_failed", again.EvidenceErrorCode)
	}
	var rows int64
	require.NoError(t, fx.db.Model(&store.SourceExtraction{}).
		Where("extractor_version = ?", sources.ExtractorVersion).Count(&rows).Error)
	assert.Equal(t, int64(1), rows)

	// 源文件替换为可解析 PDF 后，Reindex 必须能从失败态恢复。
	require.NoError(t, fx.svc.Sources.Storage.Put(ctx, key, testpdf.MakePDF(
		"BT /F1 12 Tf (page one) Tj ET",
		"BT /F1 12 Tf (page two) Tj ET",
	)))
	recovered, err := fx.svc.Reindex(ctx, fx.owner, fx.proj, refID)
	require.NoError(t, err)
	assert.Equal(t, "ready", recovered.EvidenceStatus)
	assert.Empty(t, recovered.EvidenceErrorCode)

	var ext store.SourceExtraction
	require.NoError(t, fx.db.Where("extractor_version = ?", sources.ExtractorVersion).First(&ext).Error)
	var segments int64
	require.NoError(t, fx.db.Model(&store.SourceSegment{}).
		Where("extraction_id = ?", ext.ID).Count(&segments).Error)
	assert.Equal(t, int64(2), segments, "两页 PDF 应有两段物理页定位")

	// 成功后再 Reindex 仍幂等：状态与段落数不变。
	final, err := fx.svc.Reindex(ctx, fx.owner, fx.proj, refID)
	require.NoError(t, err)
	assert.Equal(t, "ready", final.EvidenceStatus)
	var segmentsAgain int64
	require.NoError(t, fx.db.Model(&store.SourceSegment{}).
		Where("extraction_id = ?", ext.ID).Count(&segmentsAgain).Error)
	assert.Equal(t, segments, segmentsAgain)
}

func TestSyncConcurrentExpectedRevisionOneWins(t *testing.T) {
	fx := newRefFixture(t)
	fx.writeBib(t, fixtureBib)
	ctx := context.Background()

	preview, err := fx.svc.Sync(ctx, fx.owner, fx.proj, syncRequest{
		BibPath: "refs.bib", Strategy: store.ReferenceSyncMerge, DryRun: true,
	})
	require.NoError(t, err)
	require.NotEmpty(t, preview.PlanToken)
	_, _, revision, err := fx.files.GetFileRaw(ctx, fx.proj.UUID, "refs.bib", fx.owner.UUID)
	require.NoError(t, err)

	start := make(chan struct{})
	results := make([]error, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			_, err := fx.svc.Sync(ctx, fx.owner, fx.proj, syncRequest{
				BibPath: "refs.bib", Strategy: store.ReferenceSyncMerge,
				PlanToken: preview.PlanToken, ExpectedRevision: &revision,
			})
			results[i] = err
		}(i)
	}
	close(start)
	wg.Wait()

	var okCount, conflictCount int
	for _, err := range results {
		if err == nil {
			okCount++
			continue
		}
		var de *dataError
		require.ErrorAs(t, err, &de)
		assert.Equal(t, 409, de.Status, "并发落败方必须是 409")
		code := de.Data.(map[string]any)["code"]
		assert.Contains(t, []string{"plan_stale", "expected_revision_conflict"}, code)
		conflictCount++
	}
	assert.Equal(t, 1, okCount, "并发提交只能有一个成功")
	assert.Equal(t, 1, conflictCount)
	assert.Equal(t, int64(1), fx.countRefs(t), "失败方不得写入重复行")
}

func TestSyncDryRunProjectionMatchesExecute(t *testing.T) {
	fx := newRefFixture(t)
	fx.writeBib(t, fixtureBib)
	ctx := context.Background()
	req := syncRequest{BibPath: "refs.bib", Strategy: store.ReferenceSyncMerge}

	preview, err := fx.svc.Sync(ctx, fx.owner, fx.proj, syncRequest{BibPath: req.BibPath, Strategy: req.Strategy, DryRun: true})
	require.NoError(t, err)
	req.PlanToken = preview.PlanToken
	done, err := fx.svc.Sync(ctx, fx.owner, fx.proj, req)
	require.NoError(t, err)

	previewJSON, err := json.Marshal(preview.Actions)
	require.NoError(t, err)
	doneJSON, err := json.Marshal(done.Actions)
	require.NoError(t, err)
	assert.Equal(t, string(previewJSON), string(doneJSON), "dry-run 与执行必须返回同一份规范化投影")
}

func TestImportDryRunProjectionMatchesExecute(t *testing.T) {
	fx := newRefFixture(t)
	ctx := context.Background()
	req := importRequest{Source: "bibtex", Content: fixtureBib}

	preview, err := fx.svc.Import(ctx, fx.owner, fx.proj, importRequest{Source: req.Source, Content: req.Content, DryRun: true})
	require.NoError(t, err)
	req.PlanToken = preview.PlanToken
	done, err := fx.svc.Import(ctx, fx.owner, fx.proj, req)
	require.NoError(t, err)

	previewJSON, err := json.Marshal(preview.Entries)
	require.NoError(t, err)
	doneJSON, err := json.Marshal(done.Entries)
	require.NoError(t, err)
	assert.Equal(t, string(previewJSON), string(doneJSON), "dry-run 与执行必须返回同一份规范化投影")
}

func actionOf(t *testing.T, actions []syncAction, key string) string {
	t.Helper()
	for _, a := range actions {
		if a.CiteKey == key {
			return a.Action
		}
	}
	t.Fatalf("计划中缺少 %s", key)
	return ""
}

func actionFor2(t *testing.T, actions []syncAction, key string) syncAction {
	t.Helper()
	for _, a := range actions {
		if a.CiteKey == key {
			return a
		}
	}
	t.Fatalf("计划中缺少 %s", key)
	return syncAction{}
}
