package latex_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/latex"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
	"github.com/0verL1nk/GraduateProject/server/internal/testdb"
	"github.com/0verL1nk/GraduateProject/server/internal/testutil"
)

// ── 直连服务的修订/留存测试 ──

func versioningDB(t *testing.T) (*gorm.DB, latex.FilesService, *testutil.MemStorage, uuid.UUID, uuid.UUID) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(testdb.Path(t.TempDir(), "ver.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() { _ = sqlDB.Close() })
	require.NoError(t, db.AutoMigrate(store.AllModels()...))
	user := store.User{Username: "v", PasswordHash: "x"}
	require.NoError(t, db.Create(&user).Error)
	project := store.Project{Name: "p", OwnerID: user.ID}
	require.NoError(t, db.Create(&project).Error)
	mem := testutil.NewMemStorage()
	svc, err := latex.NewFilesService(db, mem)
	require.NoError(t, err)
	return db, *svc, mem, project.ID.UUID, user.ID.UUID
}

func TestUpdateFileCreatesImmutableRevisions(t *testing.T) {
	db, svc, mem, projectID, userID := versioningDB(t)
	ctx := context.Background()
	_, err := svc.CreateFile(ctx, projectID, "main.tex", "v1", userID)
	require.NoError(t, err)

	updated, err := svc.UpdateFile(ctx, projectID, "main.tex", "v2", userID)
	require.NoError(t, err)
	require.NotNil(t, updated)

	// 内容相同 → 不新增修订。
	_, err = svc.UpdateFile(ctx, projectID, "main.tex", "v2", userID)
	require.NoError(t, err)

	var file store.LatexFile
	require.NoError(t, db.Where("project_id = ? AND file_path = ?", store.UUID{UUID: projectID}, "main.tex").
		First(&file).Error)
	require.NotNil(t, file.SourceID)
	var versions []store.SourceVersion
	require.NoError(t, db.Where("source_id = ?", *file.SourceID).Order("revision").Find(&versions).Error)
	require.Len(t, versions, 2)
	assert.Equal(t, int64(1), versions[0].Revision)
	assert.Equal(t, int64(2), versions[1].Revision)
	assert.NotEqual(t, versions[0].S3Key, versions[1].S3Key, "每次保存必须是新对象，不得原地覆盖")

	// 旧修订对象仍可读且内容不变。
	old, err := mem.Get(ctx, versions[0].S3Key)
	require.NoError(t, err)
	assert.Equal(t, "v1", string(old))
	var src store.ProjectSource
	require.NoError(t, db.Where("id = ?", *file.SourceID).First(&src).Error)
	assert.Equal(t, int64(2), src.CurrentRevision)
}

func TestUpdateFileBackfillsLegacyFile(t *testing.T) {
	db, svc, mem, projectID, userID := versioningDB(t)
	ctx := context.Background()
	key := "legacy/object/key"
	require.NoError(t, mem.Put(ctx, key, []byte("old")))
	hash := "legacy-hash"
	require.NoError(t, db.Create(&store.LatexFile{
		ProjectID: store.UUID{UUID: projectID}, FilePath: "main.tex",
		S3Key: &key, ContentHash: &hash, SizeBytes: 3,
	}).Error)

	_, err := svc.UpdateFile(ctx, projectID, "main.tex", "new", userID)
	require.NoError(t, err)

	var file store.LatexFile
	require.NoError(t, db.Where("project_id = ? AND file_path = ?", store.UUID{UUID: projectID}, "main.tex").
		First(&file).Error)
	require.NotNil(t, file.SourceID)
	var versions []store.SourceVersion
	require.NoError(t, db.Where("source_id = ?", *file.SourceID).Order("revision").Find(&versions).Error)
	require.Len(t, versions, 2)
	assert.Equal(t, key, versions[0].S3Key, "回填只登记旧对象，不复制")
	assert.Equal(t, "old", string(mustGet(t, mem, versions[0].S3Key)))
	assert.Equal(t, "new", string(mustGet(t, mem, versions[1].S3Key)))
}

func mustGet(t *testing.T, mem *testutil.MemStorage, key string) []byte {
	t.Helper()
	b, err := mem.Get(context.Background(), key)
	require.NoError(t, err)
	return b
}

func TestRetentionKeepsReferencedAndRecentVersions(t *testing.T) {
	db, svc, mem, projectID, userID := versioningDB(t)
	ctx := context.Background()
	_, err := svc.CreateFile(ctx, projectID, "main.tex", "c0", userID)
	require.NoError(t, err)
	// 快速连续保存 1..6 版。
	for _, c := range []string{"c1", "c2", "c3", "c4", "c5", "c6"} {
		_, err := svc.UpdateFile(ctx, projectID, "main.tex", c, userID)
		require.NoError(t, err)
	}
	var file store.LatexFile
	require.NoError(t, db.Where("file_path = ?", "main.tex").First(&file).Error)
	require.NotNil(t, file.SourceID)
	var versions []store.SourceVersion
	require.NoError(t, db.Where("source_id = ?", *file.SourceID).Order("revision").Find(&versions).Error)
	require.Len(t, versions, 7)

	// 把最早一版加入版本（保护引用），其余只靠留存策略。
	pid := store.UUID{UUID: projectID}
	uid := store.UUID{UUID: userID}
	snap := store.ProjectSnapshot{ProjectID: pid, Kind: "auto", Reason: "proposal_apply", CreatedBy: &uid}
	require.NoError(t, db.Create(&snap).Error)
	require.NoError(t, db.Create(&store.ProjectSnapshotFile{
		SnapshotID: snap.ID, ProjectID: pid, SourceID: *file.SourceID,
		SourceVersionID: versions[0].ID, FilePath: "main.tex", SizeBytes: versions[0].SizeBytes,
	}).Error)

	svc.Retention = latex.VersionRetention{MaxRevisions: 2, RetentionDays: 0, AutoSnapshotMax: 20, ManualMax: 100}
	svc.RunGCRound(ctx)

	var remaining []store.SourceVersion
	require.NoError(t, db.Where("source_id = ?", *file.SourceID).Order("revision").Find(&remaining).Error)
	got := make([]int64, 0, len(remaining))
	for _, v := range remaining {
		got = append(got, v.Revision)
	}
	assert.Equal(t, []int64{1, 6, 7}, got, "被版本引用的 1 与最近 2 版保留，其余删除")

	// 回收意图入队；7 天后才真正删除对象。
	var cleanups []store.LatexObjectCleanup
	require.NoError(t, db.Where("project_id = ?", pid).Find(&cleanups).Error)
	assert.Len(t, cleanups, 4)
	old := time.Now().UTC().Add(-8 * 24 * time.Hour)
	require.NoError(t, db.Model(&store.LatexObjectCleanup{}).Where("project_id = ?", pid).
		Update("created_at", old).Error)
	svc.RunGCRound(ctx)
	require.NoError(t, db.Where("project_id = ?", pid).Find(&cleanups).Error)
	assert.Empty(t, cleanups)
	_, err = mem.Get(ctx, versions[1].S3Key)
	assert.Error(t, err, "无引用对象应被 GC 删除")
	_, err = mem.Get(ctx, versions[0].S3Key)
	require.NoError(t, err, "被版本引用的对象不得删除")
}

// ── HTTP 流程测试 ──

type envelope struct {
	Code int             `json:"code"`
	Data json.RawMessage `json:"data"`
	Info string          `json:"info"`
}

func decodeEnvelope(t *testing.T, resp *http.Response) envelope {
	t.Helper()
	var env envelope
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&env))
	return env
}

func createProjectAPI(t *testing.T, ts *testutil.TestServer, name string) string {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"name": name})
	resp := ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	require.Equal(t, 200, resp.StatusCode)
	env := decodeEnvelope(t, resp)
	var data struct {
		ID string `json:"id"`
	}
	require.NoError(t, json.Unmarshal(env.Data, &data))
	return data.ID
}

func putLatexFile(t *testing.T, ts *testutil.TestServer, projectID, path, content string) (revision int64) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"content": content})
	resp := ts.Do(t, http.MethodPut, "/api/v1/projects/"+projectID+"/latex-files/"+path, body)
	require.Equal(t, 200, resp.StatusCode)
	env := decodeEnvelope(t, resp)
	var data struct {
		Revision int64 `json:"revision"`
	}
	require.NoError(t, json.Unmarshal(env.Data, &data))
	return data.Revision
}

type snapshotItem struct {
	ID               string  `json:"id"`
	Name             *string `json:"name"`
	Kind             string  `json:"kind"`
	Reason           string  `json:"reason"`
	FileCount        int     `json:"file_count"`
	ChangedFileCount int     `json:"changed_file_count"`
}

func TestSnapshotAPIFlow(t *testing.T) {
	ts := testutil.New(t)
	pid := createProjectAPI(t, ts, "版本项目")
	base := "/api/v1/projects/" + pid + "/version-snapshots"

	require.Equal(t, int64(2), putLatexFile(t, ts, pid, "main.tex", "第一版内容"))

	// 手动创建
	body, _ := json.Marshal(map[string]any{"name": "初稿完成", "note": "提交前"})
	resp := ts.Do(t, http.MethodPost, base, body)
	require.Equal(t, 200, resp.StatusCode)
	var created snapshotItem
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &created))
	require.NotNil(t, created.Name)
	assert.Equal(t, "初稿完成", *created.Name)
	assert.Equal(t, "manual", created.Kind)

	// 重名 → 409 + reason
	resp = ts.Do(t, http.MethodPost, base, body)
	require.Equal(t, 409, resp.StatusCode)
	env := decodeEnvelope(t, resp)
	var reason struct {
		Reason string `json:"reason"`
	}
	require.NoError(t, json.Unmarshal(env.Data, &reason))
	assert.Equal(t, "name_duplicate", reason.Reason)

	// 空名 → 400
	resp = ts.Do(t, http.MethodPost, base, []byte(`{"name":"  "}`))
	require.Equal(t, 400, resp.StatusCode)

	// 列表
	resp = ts.Do(t, http.MethodGet, base, nil)
	require.Equal(t, 200, resp.StatusCode)
	var list struct {
		Items []snapshotItem `json:"items"`
	}
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &list))
	require.Len(t, list.Items, 1)
	assert.Equal(t, 0, list.Items[0].ChangedFileCount, "刚创建的版本与当前内容一致")

	// 修改后对比：modified + 行级文本
	require.Equal(t, int64(3), putLatexFile(t, ts, pid, "main.tex", "第二版内容"))
	resp = ts.Do(t, http.MethodGet, base+"/"+created.ID+"/files?against=current", nil)
	require.Equal(t, 200, resp.StatusCode)
	var files struct {
		Files []struct {
			FilePath string `json:"file_path"`
			Status   string `json:"status"`
		} `json:"files"`
	}
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &files))
	var mainStatus string
	for _, f := range files.Files {
		if f.FilePath == "main.tex" {
			mainStatus = f.Status
		}
	}
	assert.Equal(t, "modified", mainStatus)

	resp = ts.Do(t, http.MethodGet, base+"/"+created.ID+"/diff?path=main.tex&against=current", nil)
	require.Equal(t, 200, resp.StatusCode)
	var diff struct {
		OldText string `json:"old_text"`
		NewText string `json:"new_text"`
	}
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &diff))
	assert.Equal(t, "第一版内容", diff.OldText)
	assert.Equal(t, "第二版内容", diff.NewText)

	// 第二个版本 ↔ 第一个版本
	body2, _ := json.Marshal(map[string]any{"name": "二稿"})
	resp = ts.Do(t, http.MethodPost, base, body2)
	require.Equal(t, 200, resp.StatusCode)
	var second snapshotItem
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &second))
	resp = ts.Do(t, http.MethodGet, base+"/"+second.ID+"/files?against="+created.ID, nil)
	require.Equal(t, 200, resp.StatusCode)
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &files))
	mainStatus = ""
	for _, f := range files.Files {
		if f.FilePath == "main.tex" {
			mainStatus = f.Status
		}
	}
	assert.Equal(t, "modified", mainStatus)

	// 自动版本可创建，也可删除（只删标签行，不动文件与修订）
	resp = ts.Do(t, http.MethodPost, base+"/auto", []byte(`{"reason":"sync_import"}`))
	require.Equal(t, 200, resp.StatusCode)
	var auto snapshotItem
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &auto))
	assert.Equal(t, "auto", auto.Kind)
	resp = ts.Do(t, http.MethodDelete, base+"/"+auto.ID, nil)
	require.Equal(t, 200, resp.StatusCode)

	// 手动版本可删除
	resp = ts.Do(t, http.MethodDelete, base+"/"+second.ID, nil)
	require.Equal(t, 200, resp.StatusCode)

	// 删除后取文件 → 404
	resp = ts.Do(t, http.MethodGet, base+"/"+second.ID+"/files?against=current", nil)
	require.Equal(t, 404, resp.StatusCode)
}

func createLatexFile(t *testing.T, ts *testutil.TestServer, projectID, path, content string) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"path": path, "content": content})
	resp := ts.Do(t, http.MethodPost, "/api/v1/projects/"+projectID+"/latex-files", body)
	require.Equal(t, 200, resp.StatusCode)
}

func getLatexContent(t *testing.T, ts *testutil.TestServer, projectID, path string) string {
	t.Helper()
	resp := ts.Do(t, http.MethodGet, "/api/v1/projects/"+projectID+"/latex-files/"+path, nil)
	require.Equal(t, 200, resp.StatusCode)
	var data struct {
		Content string `json:"content"`
	}
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &data))
	return data.Content
}

func createSnapshotAPI(t *testing.T, ts *testutil.TestServer, base, name string) snapshotItem {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"name": name})
	resp := ts.Do(t, http.MethodPost, base, body)
	require.Equal(t, 200, resp.StatusCode)
	var snap snapshotItem
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &snap))
	return snap
}

type restoreResult struct {
	AlreadyCurrent       bool    `json:"already_current"`
	Restored             int     `json:"restored"`
	Moved                int     `json:"moved"`
	Revived              int     `json:"revived"`
	Deleted              int     `json:"deleted"`
	PreRestoreSnapshotID *string `json:"pre_restore_snapshot_id"`
}

func restoreSnapshotAPI(t *testing.T, ts *testutil.TestServer, base, snapshotID string,
	payload map[string]any) (int, restoreResult, string) {
	t.Helper()
	body, _ := json.Marshal(payload)
	resp := ts.Do(t, http.MethodPost, base+"/"+snapshotID+"/restore", body)
	var env struct {
		Code int             `json:"code"`
		Data json.RawMessage `json:"data"`
	}
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&env))
	var out restoreResult
	var reason string
	if resp.StatusCode == 200 {
		require.NoError(t, json.Unmarshal(env.Data, &out))
	} else {
		var d struct {
			Reason string `json:"reason"`
		}
		if len(env.Data) > 0 {
			_ = json.Unmarshal(env.Data, &d)
		}
		reason = d.Reason
	}
	return resp.StatusCode, out, reason
}

func listFilePaths(t *testing.T, ts *testutil.TestServer, projectID string) []string {
	t.Helper()
	resp := ts.Do(t, http.MethodGet, "/api/v1/projects/"+projectID+"/latex-files", nil)
	require.Equal(t, 200, resp.StatusCode)
	var data struct {
		Files []struct {
			FilePath string `json:"file_path"`
		} `json:"files"`
	}
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &data))
	out := make([]string, 0, len(data.Files))
	for _, f := range data.Files {
		out = append(out, f.FilePath)
	}
	return out
}

func TestRestoreSnapshotFlow(t *testing.T) {
	ts := testutil.New(t)
	pid := createProjectAPI(t, ts, "恢复项目")
	base := "/api/v1/projects/" + pid + "/version-snapshots"

	require.Equal(t, int64(2), putLatexFile(t, ts, pid, "main.tex", "第一版内容"))
	createLatexFile(t, ts, pid, "chapter1.tex", "第一章原稿")
	snap := createSnapshotAPI(t, ts, base, "初稿完成")

	// 改内容、加新文件
	require.Equal(t, int64(3), putLatexFile(t, ts, pid, "main.tex", "第二版内容"))
	putLatexFile(t, ts, pid, "chapter1.tex", "第一章改稿")
	createLatexFile(t, ts, pid, "extra.tex", "快照之后新增")

	// 单文件恢复：只动指定文件，并自动保存恢复前状态
	status, res, _ := restoreSnapshotAPI(t, ts, base, snap.ID, map[string]any{
		"mode": "file", "file_path": "main.tex",
	})
	require.Equal(t, 200, status)
	assert.False(t, res.AlreadyCurrent)
	assert.GreaterOrEqual(t, res.Restored, 1)
	require.NotNil(t, res.PreRestoreSnapshotID)
	assert.Equal(t, "第一版内容", getLatexContent(t, ts, pid, "main.tex"))
	assert.Equal(t, "第一章改稿", getLatexContent(t, ts, pid, "chapter1.tex"), "单文件恢复不得波及其它文件")

	// 重复恢复：幂等，不建保护版本
	status, res, _ = restoreSnapshotAPI(t, ts, base, snap.ID, map[string]any{
		"mode": "file", "file_path": "main.tex",
	})
	require.Equal(t, 200, status)
	assert.True(t, res.AlreadyCurrent)
	assert.Nil(t, res.PreRestoreSnapshotID)

	// 整项目恢复：内容回到快照、快照后新增的文件被删除
	status, res, _ = restoreSnapshotAPI(t, ts, base, snap.ID, map[string]any{"mode": "all"})
	require.Equal(t, 200, status)
	assert.False(t, res.AlreadyCurrent)
	assert.GreaterOrEqual(t, res.Deleted, 1)
	assert.Equal(t, "第一版内容", getLatexContent(t, ts, pid, "main.tex"))
	assert.Equal(t, "第一章原稿", getLatexContent(t, ts, pid, "chapter1.tex"))
	assert.NotContains(t, listFilePaths(t, ts, pid), "extra.tex")

	// 再恢复一次 → 已与版本一致
	status, res, _ = restoreSnapshotAPI(t, ts, base, snap.ID, map[string]any{"mode": "all"})
	require.Equal(t, 200, status)
	assert.True(t, res.AlreadyCurrent)
}

func TestRestoreRevivesDeletedFile(t *testing.T) {
	ts := testutil.New(t)
	pid := createProjectAPI(t, ts, "找回项目")
	base := "/api/v1/projects/" + pid + "/version-snapshots"
	createLatexFile(t, ts, pid, "appendix.tex", "附录内容")
	snap := createSnapshotAPI(t, ts, base, "含附录")

	resp := ts.Do(t, http.MethodDelete, "/api/v1/projects/"+pid+"/latex-files/appendix.tex", nil)
	require.Equal(t, 200, resp.StatusCode)
	assert.NotContains(t, listFilePaths(t, ts, pid), "appendix.tex")

	status, res, _ := restoreSnapshotAPI(t, ts, base, snap.ID, map[string]any{"mode": "all"})
	require.Equal(t, 200, status)
	assert.GreaterOrEqual(t, res.Revived, 1)
	assert.Contains(t, listFilePaths(t, ts, pid), "appendix.tex")
	assert.Equal(t, "附录内容", getLatexContent(t, ts, pid, "appendix.tex"))
}

func TestRestorePathConflictAndWholeProjectResolution(t *testing.T) {
	ts := testutil.New(t)
	pid := createProjectAPI(t, ts, "路径项目")
	base := "/api/v1/projects/" + pid + "/version-snapshots"
	createLatexFile(t, ts, pid, "old.tex", "原件")
	snap := createSnapshotAPI(t, ts, base, "改名前")

	resp := ts.Do(t, http.MethodPost, "/api/v1/projects/"+pid+"/latex-files/old.tex/rename",
		[]byte(`{"new_path":"renamed.tex"}`))
	require.Equal(t, 200, resp.StatusCode)
	createLatexFile(t, ts, pid, "old.tex", "占位的新文件")

	status, _, reason := restoreSnapshotAPI(t, ts, base, snap.ID, map[string]any{
		"mode": "file", "file_path": "old.tex",
	})
	require.Equal(t, 409, status)
	assert.Equal(t, "path_conflict", reason)

	status, res, _ := restoreSnapshotAPI(t, ts, base, snap.ID, map[string]any{"mode": "all"})
	require.Equal(t, 200, status)
	assert.GreaterOrEqual(t, res.Moved, 1)
	assert.GreaterOrEqual(t, res.Deleted, 1)
	assert.Equal(t, "原件", getLatexContent(t, ts, pid, "old.tex"))
	assert.NotContains(t, listFilePaths(t, ts, pid), "renamed.tex")
}

func TestRestoreMissingObjectChangesNothing(t *testing.T) {
	db, svc, mem, projectID, userID := versioningDB(t)
	ctx := context.Background()
	_, err := svc.CreateFile(ctx, projectID, "main.tex", "v1", userID)
	require.NoError(t, err)
	snap, err := svc.CreateSnapshot(ctx, projectID, userID, "保护点", "", latex.SnapshotKindManual, "")
	require.NoError(t, err)
	_, err = svc.UpdateFile(ctx, projectID, "main.tex", "v2", userID)
	require.NoError(t, err)

	var file store.LatexFile
	require.NoError(t, db.Where("project_id = ? AND file_path = ?",
		store.UUID{UUID: projectID}, "main.tex").First(&file).Error)
	var versions []store.SourceVersion
	require.NoError(t, db.Where("source_id = ?", *file.SourceID).Order("revision").Find(&versions).Error)
	require.Len(t, versions, 2)
	require.NoError(t, mem.Delete(ctx, versions[0].S3Key))

	sid, err := uuid.Parse(snap.ID)
	require.NoError(t, err)
	_, err = svc.RestoreSnapshot(ctx, projectID, userID, sid, "file", "main.tex")
	require.ErrorIs(t, err, latex.ErrRestoreContentMissing)

	content, _, _, err := svc.GetFileRaw(ctx, projectID, "main.tex", userID)
	require.NoError(t, err)
	assert.Equal(t, "v2", string(content), "预检失败不得做任何修改")
	var after store.ProjectSource
	require.NoError(t, db.Where("id = ?", *file.SourceID).First(&after).Error)
	assert.Equal(t, int64(2), after.CurrentRevision)
}

func TestUpdateFileExpectedRevision(t *testing.T) {
	ts := testutil.New(t)
	pid := createProjectAPI(t, ts, "并发保存项目")
	path := "/api/v1/projects/" + pid + "/latex-files/main.tex"
	body := func(content string, expected *int64) []byte {
		payload := map[string]any{"content": content}
		if expected != nil {
			payload["expected_revision"] = *expected
		}
		b, _ := json.Marshal(payload)
		return b
	}
	rev := putLatexFile(t, ts, pid, "main.tex", "第一版")
	stale := rev - 1
	resp := ts.Do(t, http.MethodPut, path, body("第二版", &stale))
	require.Equal(t, 409, resp.StatusCode)
	var env struct {
		Data struct {
			Reason string `json:"reason"`
		} `json:"data"`
	}
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&env))
	assert.Equal(t, "revision_conflict", env.Data.Reason)
	assert.Equal(t, "第一版", getLatexContent(t, ts, pid, "main.tex"))

	resp = ts.Do(t, http.MethodPut, path, body("第二版", &rev))
	require.Equal(t, 200, resp.StatusCode)
	assert.Equal(t, "第二版", getLatexContent(t, ts, pid, "main.tex"))

	// 未携带版本号仍接受（限期开关默认关闭）
	resp = ts.Do(t, http.MethodPut, path, body("第三版", nil))
	require.Equal(t, 200, resp.StatusCode)
}

// 存量文件（未登记修订）列表里 revision 为 0，前端会把 0 原样带回；
// 惰性回填会把它变成 revision 1，基准必须跟着换成 1，否则首次保存必然 409。
func TestUpdateFileLegacyFileAcceptsZeroExpectedRevision(t *testing.T) {
	ts := testutil.New(t)
	pid := createProjectAPI(t, ts, "存量项目")
	require.NoError(t, ts.DB.Create(&store.LatexFile{
		ProjectID: store.UUID{UUID: uuid.MustParse(pid)}, FilePath: "legacy.tex",
	}).Error)

	payload, _ := json.Marshal(map[string]any{"content": "首次保存", "expected_revision": 0})
	resp := ts.Do(t, http.MethodPut, "/api/v1/projects/"+pid+"/latex-files/legacy.tex", payload)
	require.Equal(t, 200, resp.StatusCode)
	env := decodeEnvelope(t, resp)
	var data struct {
		Revision int64 `json:"revision"`
	}
	require.NoError(t, json.Unmarshal(env.Data, &data))
	assert.Equal(t, int64(2), data.Revision, "回填的 revision 1 + 本次保存")
	assert.Equal(t, "首次保存", getLatexContent(t, ts, pid, "legacy.tex"))

	// 回填完成后旧基准 0 不再成立：仍按并发冲突拒绝。
	resp = ts.Do(t, http.MethodPut, "/api/v1/projects/"+pid+"/latex-files/legacy.tex", payload)
	require.Equal(t, 409, resp.StatusCode)
}

func TestSnapshotPermissionIsolation(t *testing.T) {
	ts := testutil.New(t)
	pid := createProjectAPI(t, ts, "私有项目")
	base := "/api/v1/projects/" + pid + "/version-snapshots"
	putLatexFile(t, ts, pid, "main.tex", "内容")
	body, _ := json.Marshal(map[string]any{"name": "私密版本"})
	resp := ts.Do(t, http.MethodPost, base, body)
	require.Equal(t, 200, resp.StatusCode)
	var snap snapshotItem
	require.NoError(t, json.Unmarshal(decodeEnvelope(t, resp).Data, &snap))

	// 另一个用户
	other := store.User{Username: "other", PasswordHash: "x"}
	require.NoError(t, ts.DB.Create(&other).Error)
	token, err := auth.CreateAccessToken("test", other.ID.String(), 30)
	require.NoError(t, err)
	doAs := func(method, path string, body []byte) *http.Response {
		req, err := http.NewRequest(method, ts.URL+path, bytes.NewReader(body))
		require.NoError(t, err)
		req.Header.Set("Authorization", "Bearer "+token)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		t.Cleanup(func() { _ = resp.Body.Close() })
		return resp
	}
	// B 用户访问 A 的版本：列表/创建/删除/对比/恢复一律 404（不泄露存在性）。
	require.Equal(t, 404, doAs(http.MethodGet, base, nil).StatusCode)
	require.Equal(t, 404, doAs(http.MethodPost, base, []byte(`{"name":"x"}`)).StatusCode)
	require.Equal(t, 404, doAs(http.MethodDelete, base+"/"+snap.ID, nil).StatusCode)
	require.Equal(t, 404, doAs(http.MethodGet, base+"/"+snap.ID+"/files?against=current", nil).StatusCode)

	// 同用户跨项目：用项目 A 的版本 id 在项目 B 下访问 → 404。
	pid2 := createProjectAPI(t, ts, "另一个项目")
	require.Equal(t, 404, ts.Do(t, http.MethodGet,
		"/api/v1/projects/"+pid2+"/version-snapshots/"+snap.ID+"/files?against=current", nil).StatusCode)
}
