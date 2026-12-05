package projects_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
	"github.com/0verL1nk/GraduateProject/server/internal/testutil"
)

// 契约来源：backend/api/routes/projects.py + tests/test_projects_routes.py 语义

func decodeData(t *testing.T, resp *http.Response) map[string]any {
	t.Helper()
	var m map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&m))
	require.Equal(t, float64(200), m["code"], "body: %v", m)
	return m["data"].(map[string]any)
}

func createProject(t *testing.T, ts *testutil.TestServer, name string) map[string]any {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"name": name})
	resp := ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	require.Equal(t, 200, resp.StatusCode, "创建项目应成功")
	return decodeData(t, resp)
}

// 切换场景只改 projects.scenario：已有 LaTeX 文件数量与路径必须原样保留。
func TestScenarioSwitchKeepsExistingFiles(t *testing.T) {
	ts := testutil.New(t)
	p := createProject(t, ts, "场景切换不丢内容")
	projectID := p["id"].(string)
	uid := uuid.MustParse(projectID)

	var before []store.LatexFile
	require.NoError(t, ts.DB.Where("project_id = ?", store.UUID{UUID: uid}).Find(&before).Error)
	require.Len(t, before, 10)

	body, err := json.Marshal(map[string]any{"scenario": store.ScenarioIntroPaper})
	require.NoError(t, err)
	resp := ts.Do(t, http.MethodPut, "/api/v1/projects/"+projectID, body)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Equal(t, store.ScenarioIntroPaper, decodeData(t, resp)["scenario"])

	var after []store.LatexFile
	require.NoError(t, ts.DB.Where("project_id = ?", store.UUID{UUID: uid}).Find(&after).Error)
	beforePaths := make([]string, 0, len(before))
	for _, file := range before {
		beforePaths = append(beforePaths, file.FilePath)
	}
	afterPaths := make([]string, 0, len(after))
	for _, file := range after {
		afterPaths = append(afterPaths, file.FilePath)
	}
	assert.ElementsMatch(t, beforePaths, afterPaths)

	bad, err := json.Marshal(map[string]any{"scenario": "unknown"})
	require.NoError(t, err)
	resp = ts.Do(t, http.MethodPut, "/api/v1/projects/"+projectID, bad)
	assert.Equal(t, http.StatusUnprocessableEntity, resp.StatusCode)
}

func TestProjectCreationFailsAndRollsBackWhenDefaultTemplateFails(t *testing.T) {
	ts := testutil.New(t)
	ts.ProjectService.OnCreate = func(context.Context, uuid.UUID, uuid.UUID, string) error {
		return errors.New("object storage unavailable")
	}
	body, err := json.Marshal(map[string]any{"name": "缺少模板不能成功"})
	require.NoError(t, err)
	resp := ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	require.Equal(t, http.StatusInternalServerError, resp.StatusCode)
	var envelope map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&envelope))
	assert.Contains(t, envelope["info"], "默认 LaTeX 模板创建失败")

	var count int64
	require.NoError(t, ts.DB.Unscoped().Model(&store.Project{}).Where("owner_id = ?", ts.UserID()).Count(&count).Error)
	assert.Zero(t, count, "模板失败后不应保留一个表面创建成功的项目")
}

func TestProjectCRUDAndTrashFlow(t *testing.T) {
	ts := testutil.New(t)

	// 创建
	p := createProject(t, ts, "毕设论文")
	require.NotEmpty(t, p["id"])
	assert.Equal(t, "active", p["status"])
	assert.Equal(t, "undergraduate_thesis", p["scenario"])
	assert.Equal(t, false, p["is_deleted"])
	assert.Equal(t, nil, p["group"], "无分组时 group 为 null")
	assert.Contains(t, p, "created_at")

	// 列表
	resp := ts.Do(t, http.MethodGet, "/api/v1/projects/", nil)
	require.Equal(t, 200, resp.StatusCode)
	var list []any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&struct {
		Data *[]any `json:"data"`
	}{Data: &list}))
	assert.Len(t, list, 1)

	// 重名 → 400
	body, _ := json.Marshal(map[string]any{"name": "毕设论文"})
	resp = ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	assert.Equal(t, 400, resp.StatusCode)

	// 更新
	body, _ = json.Marshal(map[string]any{"description": "第一版"})
	pid := p["id"].(string)
	resp = ts.Do(t, http.MethodPut, "/api/v1/projects/"+pid, body)
	require.Equal(t, 200, resp.StatusCode)
	assert.Equal(t, "第一版", decodeData(t, resp)["description"])

	// 软删 → 列表隐藏
	resp = ts.Do(t, http.MethodDelete, "/api/v1/projects/"+pid, nil)
	require.Equal(t, 200, resp.StatusCode)

	resp = ts.Do(t, http.MethodGet, "/api/v1/projects/", nil)
	var empty []any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&struct {
		Data *[]any `json:"data"`
	}{Data: &empty}))
	assert.Len(t, empty, 0, "软删后默认列表不显示")

	// include_deleted=true 可见
	resp = ts.Do(t, http.MethodGet, "/api/v1/projects/?include_deleted=true", nil)
	var all []any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&struct {
		Data *[]any `json:"data"`
	}{Data: &all}))
	assert.Len(t, all, 1)

	// trash 列表
	resp = ts.Do(t, http.MethodGet, "/api/v1/projects/trash", nil)
	require.Equal(t, 200, resp.StatusCode)
	var trash []map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&struct {
		Data *[]map[string]any `json:"data"`
	}{Data: &trash}))
	require.Len(t, trash, 1)
	assert.Equal(t, "project", trash[0]["type"])
	assert.Equal(t, "毕设论文", trash[0]["name"])
	od := trash[0]["original_data"].(map[string]any)
	assert.Equal(t, "active", od["status"])

	// 恢复
	resp = ts.Do(t, http.MethodPost, "/api/v1/projects/trash/project/"+pid+"/restore", nil)
	require.Equal(t, 200, resp.StatusCode)
	resp = ts.Do(t, http.MethodGet, "/api/v1/projects/", nil)
	var restored []any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&struct {
		Data *[]any `json:"data"`
	}{Data: &restored}))
	assert.Len(t, restored, 1)

	// 彻底删除
	resp = ts.Do(t, http.MethodDelete, "/api/v1/projects/"+pid, nil)
	require.Equal(t, 200, resp.StatusCode)
	resp = ts.Do(t, http.MethodDelete, "/api/v1/projects/trash/project/"+pid, nil)
	require.Equal(t, 200, resp.StatusCode)
	resp = ts.Do(t, http.MethodGet, "/api/v1/projects/trash", nil)
	var trash2 []any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&struct {
		Data *[]any `json:"data"`
	}{Data: &trash2}))
	assert.Len(t, trash2, 0)
}

func TestProjectScenarioSelectionAndValidation(t *testing.T) {
	ts := testutil.New(t)
	body, _ := json.Marshal(map[string]any{"name": "入门论文", "scenario": "intro_paper"})
	resp := ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	project := decodeData(t, resp)
	assert.Equal(t, "intro_paper", project["scenario"])

	body, _ = json.Marshal(map[string]any{"name": "错误场景", "scenario": "unknown"})
	resp = ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	assert.Equal(t, http.StatusUnprocessableEntity, resp.StatusCode)
}

func TestProjectImportCreateIsIdempotentAndRejectsContentConflict(t *testing.T) {
	ts := testutil.New(t)
	key := map[string]string{
		"X-PaperSage-Import-Bundle-Id": uuid.NewString(),
		"X-PaperSage-Import-Local-Id":  uuid.NewString(),
	}
	create := func(name string) *http.Response {
		t.Helper()
		body, err := json.Marshal(map[string]string{"name": name})
		require.NoError(t, err)
		return ts.DoWithHeaders(t, http.MethodPost, "/api/v1/projects/", body, key)
	}
	first := create("Imported project")
	require.Equal(t, http.StatusOK, first.StatusCode)
	firstData := decodeData(t, first)

	retry := create("Imported project")
	require.Equal(t, http.StatusOK, retry.StatusCode)
	assert.Equal(t, firstData["id"], decodeData(t, retry)["id"])

	conflict := create("Changed project content")
	assert.Equal(t, http.StatusConflict, conflict.StatusCode)
	var count int64
	require.NoError(t, ts.DB.Model(&store.Project{}).Where("owner_id = ?", ts.UserID()).Count(&count).Error)
	assert.EqualValues(t, 1, count)

	partial := ts.DoWithHeaders(t, http.MethodPost, "/api/v1/projects/", []byte(`{"name":"Partial key"}`), map[string]string{
		"X-PaperSage-Import-Bundle-Id": uuid.NewString(),
	})
	assert.Equal(t, http.StatusUnprocessableEntity, partial.StatusCode)
}

func TestGroupsFlow(t *testing.T) {
	ts := testutil.New(t)

	// 两个组：sort_order 0,1
	body, _ := json.Marshal(map[string]any{"name": "课程作业"})
	resp := ts.Do(t, http.MethodPost, "/api/v1/projects/groups", body)
	require.Equal(t, 200, resp.StatusCode)
	g1 := decodeData(t, resp)
	assert.Equal(t, float64(0), g1["sort_order"])

	body, _ = json.Marshal(map[string]any{"name": "科研"})
	resp = ts.Do(t, http.MethodPost, "/api/v1/projects/groups", body)
	require.Equal(t, 200, resp.StatusCode)
	g2 := decodeData(t, resp)
	assert.Equal(t, float64(1), g2["sort_order"])

	// 项目挂组
	g2ID := g2["id"].(string)
	body, _ = json.Marshal(map[string]any{"name": "带组项目", "group_id": g2ID})
	resp = ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	require.Equal(t, 200, resp.StatusCode)
	pd := decodeData(t, resp)
	grp := pd["group"].(map[string]any)
	assert.Equal(t, "科研", grp["name"])

	// 未知组 → 400
	body, _ = json.Marshal(map[string]any{"name": "x", "group_id": "00000000-0000-0000-0000-000000000000"})
	resp = ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	assert.Equal(t, 400, resp.StatusCode)

	// 删组 → 项目 group_id 置空
	resp = ts.Do(t, http.MethodDelete, "/api/v1/projects/groups/"+g2ID, nil)
	require.Equal(t, 200, resp.StatusCode)

	resp = ts.Do(t, http.MethodGet, "/api/v1/projects/"+pd["id"].(string), nil)
	require.Equal(t, 200, resp.StatusCode)
	assert.Equal(t, nil, decodeData(t, resp)["group_id"], "删组后项目应回到未分组")

	// 删除不存在的组 → 404
	resp = ts.Do(t, http.MethodDelete, "/api/v1/projects/groups/"+g2ID, nil)
	assert.Equal(t, 404, resp.StatusCode)
}

// 他人项目不可见（owner 隔离 → 404）
func TestOwnerIsolation(t *testing.T) {
	ts := testutil.New(t)
	other := store.User{Username: "other", PasswordHash: "x"}
	require.NoError(t, ts.DB.Create(&other).Error)
	p := store.Project{Name: "别人的", OwnerID: other.ID}
	require.NoError(t, ts.DB.Create(&p).Error)

	resp := ts.Do(t, http.MethodGet, "/api/v1/projects/"+p.ID.String(), nil)
	assert.Equal(t, 404, resp.StatusCode)
}

func TestPurgeProjectRunsCleanupHook(t *testing.T) {
	ts := testutil.New(t)
	p := store.Project{Name: "待永久删除", OwnerID: ts.UserID(), Status: "active"}
	require.NoError(t, ts.DB.Create(&p).Error)
	require.NoError(t, ts.DB.Delete(&p).Error)

	var purged store.UUID
	ts.ProjectService.OnPurge = func(_ context.Context, id store.UUID, _ []string) { purged = id }
	resp := ts.Do(t, http.MethodDelete, "/api/v1/projects/trash/project/"+p.ID.String(), nil)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Equal(t, p.ID, purged, "永久删除项目必须触发对象存储与派生索引清理")
}

func strPtr(s string) *string { return &s }
func intPtr(i int) *int       { return &i }

// countRows 统计某表满足条件的行数（含软删行）。
func countRows[T any](t *testing.T, db *gorm.DB, query string, args ...any) int64 {
	t.Helper()
	var n int64
	require.NoError(t, db.Unscoped().Model(new(T)).Where(query, args...).Count(&n).Error)
	return n
}

// seedProjectSourceChain 造一条完整资料链：project_sources → source_versions
// （含自引用 restored_from）→ source_extractions → source_segments，外加
// documents / latex_files / agent_artifacts。返回项目与其主来源。
func seedProjectSourceChain(t *testing.T, db *gorm.DB, ownerID store.UUID, name string) (store.Project, store.ProjectSource) {
	t.Helper()
	p := store.Project{Name: name, OwnerID: ownerID, Status: "active"}
	require.NoError(t, db.Create(&p).Error)

	src := store.ProjectSource{ProjectID: p.ID, Kind: "document", CurrentRevision: 2}
	require.NoError(t, db.Create(&src).Error)

	v1 := store.SourceVersion{SourceID: src.ID, Revision: 1, S3Key: "sources/original.pdf", ContentSHA256: "sha-v1", SizeBytes: 10}
	require.NoError(t, db.Create(&v1).Error)
	v2 := store.SourceVersion{SourceID: src.ID, Revision: 2, S3Key: "sources/original.pdf", ContentSHA256: "sha-v2", SizeBytes: 10, RestoredFromID: &v1.ID}
	require.NoError(t, db.Create(&v2).Error)

	extraction := store.SourceExtraction{SourceVersionID: v2.ID, ExtractorVersion: "v1", TextS3Key: strPtr("sources/original.pdf.txt")}
	require.NoError(t, db.Create(&extraction).Error)
	segment := store.SourceSegment{ExtractionID: extraction.ID, Ordinal: 0, StartByte: 0, EndByte: 10, LocatorKind: "page", PhysicalPage: intPtr(1)}
	require.NoError(t, db.Create(&segment).Error)

	require.NoError(t, db.Create(&store.Document{
		Name: "original.pdf", Type: "application/pdf", S3Key: "documents/original.pdf",
		ProjectID: p.ID, OwnerID: ownerID, SourceID: &src.ID,
	}).Error)
	require.NoError(t, db.Create(&store.LatexFile{ProjectID: p.ID, FilePath: "main.tex", S3Key: strPtr("latex/main.tex")}).Error)
	require.NoError(t, db.Create(&store.AgentArtifact{
		ProjectID: p.ID, Kind: "text", S3Key: "artifacts/report.txt", Mime: "text/plain",
	}).Error)

	// 版本历史链路：版本 → 文件指针（对 source_versions / project_sources 均 RESTRICT），
	// 永久删除必须先清它，否则存过稿的项目删不掉。
	snap := store.ProjectSnapshot{ProjectID: p.ID, Kind: "auto", Reason: "sync_import"}
	require.NoError(t, db.Create(&snap).Error)
	require.NoError(t, db.Create(&store.ProjectSnapshotFile{
		SnapshotID: snap.ID, ProjectID: p.ID, SourceID: src.ID, SourceVersionID: v2.ID,
		FilePath: "main.tex", SizeBytes: 10,
	}).Error)
	require.NoError(t, db.Create(&store.LatexObjectCleanup{
		ProjectID: p.ID, ObjectKey: "latex-file-objects/" + p.ID.String() + "/orphan",
	}).Error)
	return p, src
}

func TestPurgeProjectWithMaterialsRemovesWholeSourceChain(t *testing.T) {
	ts := testutil.New(t)
	p, src := seedProjectSourceChain(t, ts.DB, ts.UserID(), "含资料项目")
	require.NoError(t, ts.DB.Delete(&p).Error)

	var purgedID store.UUID
	var purgedKeys []string
	ts.ProjectService.OnPurge = func(_ context.Context, id store.UUID, keys []string) {
		purgedID, purgedKeys = id, keys
	}

	resp := ts.Do(t, http.MethodDelete, "/api/v1/projects/trash/project/"+p.ID.String(), nil)
	require.Equal(t, http.StatusOK, resp.StatusCode)

	assert.Equal(t, p.ID, purgedID)
	assert.ElementsMatch(t, []string{
		"documents/original.pdf",
		"sources/original.pdf",
		"sources/original.pdf.txt",
		"latex/main.tex",
		"artifacts/report.txt",
	}, purgedKeys, "对象 key 必须去重，并覆盖资料原文件、抽取文本、稿件与产物")

	assert.Zero(t, countRows[store.Document](t, ts.DB, "project_id = ?", p.ID))
	assert.Zero(t, countRows[store.LatexFile](t, ts.DB, "project_id = ?", p.ID))
	assert.Zero(t, countRows[store.ProjectSource](t, ts.DB, "project_id = ?", p.ID))
	assert.Zero(t, countRows[store.SourceVersion](t, ts.DB, "source_id = ?", src.ID))
	assert.Zero(t, countRows[store.SourceExtraction](t, ts.DB, "source_version_id IN (?)",
		ts.DB.Model(&store.SourceVersion{}).Select("id").Where("source_id = ?", src.ID)))
	assert.Zero(t, countRows[store.SourceSegment](t, ts.DB, "extraction_id IN (?)",
		ts.DB.Model(&store.SourceExtraction{}).Select("id").Where("source_version_id IN (?)",
			ts.DB.Model(&store.SourceVersion{}).Select("id").Where("source_id = ?", src.ID))))
	assert.Zero(t, countRows[store.ProjectSnapshotFile](t, ts.DB, "project_id = ?", p.ID))
	assert.Zero(t, countRows[store.ProjectSnapshot](t, ts.DB, "project_id = ?", p.ID))
	assert.Zero(t, countRows[store.LatexObjectCleanup](t, ts.DB, "project_id = ?", p.ID))
	assert.Zero(t, countRows[store.Project](t, ts.DB, "id = ?", p.ID))

	// 已彻底删除的项目再次删除 → 404（只有零行才是「不在回收站」）。
	resp = ts.Do(t, http.MethodDelete, "/api/v1/projects/trash/project/"+p.ID.String(), nil)
	assert.Equal(t, http.StatusNotFound, resp.StatusCode)
}

func TestPurgeProjectDBErrorIsNot404(t *testing.T) {
	ts := testutil.New(t)
	p, _ := seedProjectSourceChain(t, ts.DB, ts.UserID(), "删除会失败的项目")
	require.NoError(t, ts.DB.Delete(&p).Error)
	// 注入等价的执行期故障：段表不存在 → 事务内 DELETE 失败。
	require.NoError(t, ts.DB.Migrator().DropTable(&store.SourceSegment{}))

	resp := ts.Do(t, http.MethodDelete, "/api/v1/projects/trash/project/"+p.ID.String(), nil)
	require.Equal(t, http.StatusInternalServerError, resp.StatusCode)
	var envelope map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&envelope))
	assert.Equal(t, "Project purge failed", envelope["info"], "执行错误必须显式报错，不能包装成「不在回收站」")

	var remaining int64
	require.NoError(t, ts.DB.Unscoped().Model(&store.Project{}).
		Where("id = ? AND deleted_at IS NOT NULL", p.ID).Count(&remaining).Error)
	assert.EqualValues(t, 1, remaining, "删除执行失败必须回滚，项目仍留在回收站")
}
