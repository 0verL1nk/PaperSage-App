package latex_test

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
	"github.com/0verL1nk/GraduateProject/server/internal/testutil"
)

// 契约来源：backend/api/routes/latex_files.py + file_service.py

func seed(t *testing.T) (*testutil.TestServer, store.Project) {
	t.Helper()
	ts := testutil.New(t)
	p := store.Project{Name: "LP", OwnerID: ts.UserID()}
	require.NoError(t, ts.DB.Create(&p).Error)
	return ts, p
}

func latexPath(p store.Project, suffix string) string {
	return "/api/v1/projects/" + p.ID.String() + "/latex-files" + suffix
}

func TestProjectCreateSeedsMainTex(t *testing.T) {
	ts := testutil.New(t)
	// 经 projects 域创建项目 → 模板钩子应生成 main.tex
	body, _ := json.Marshal(map[string]any{"name": "模板项目"})
	resp := ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	require.Equal(t, 200, resp.StatusCode)
	var m map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&m))
	pid := m["data"].(map[string]any)["id"].(string)

	resp = ts.Do(t, http.MethodGet, "/api/v1/projects/"+pid+"/latex-files/", nil)
	require.Equal(t, 200, resp.StatusCode)
	var lm struct {
		Data struct {
			Files []map[string]any `json:"files"`
		} `json:"data"`
	}
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&lm))
	require.Len(t, lm.Data.Files, 10)
	var mainFile map[string]any
	for _, file := range lm.Data.Files {
		if file["file_path"] == "main.tex" {
			mainFile = file
		}
	}
	require.NotNil(t, mainFile)
	assert.NotZero(t, mainFile["size_bytes"])
}

func TestFileCRUDFlow(t *testing.T) {
	ts, p := seed(t)

	// 创建（JSON）
	body, _ := json.Marshal(map[string]any{"path": "chapters/intro.tex", "content": "\\section{Intro}"})
	resp := ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
	require.Equal(t, 200, resp.StatusCode)
	var m map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&m))
	f := m["data"].(map[string]any)
	assert.Equal(t, "chapters/intro.tex", f["file_path"])
	assert.Equal(t, "text/plain", f["content_type"])
	assert.Contains(t, f, "last_saved_at")

	// 重复创建 → 400
	resp = ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
	assert.Equal(t, 400, resp.StatusCode)

	// 读取文本 → JSON 信封 {path, content}
	resp = ts.Do(t, http.MethodGet, latexPath(p, "/chapters/intro.tex"), nil)
	require.Equal(t, 200, resp.StatusCode)
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&m))
	d := m["data"].(map[string]any)
	assert.Equal(t, "chapters/intro.tex", d["path"])
	assert.Equal(t, "\\section{Intro}", d["content"])

	// 更新（内容不变 → 跳过；变化 → 新 hash）
	body, _ = json.Marshal(map[string]any{"content": "\\section{Intro v2}"})
	resp = ts.Do(t, http.MethodPut, latexPath(p, "/chapters/intro.tex"), body)
	require.Equal(t, 200, resp.StatusCode)
	resp = ts.Do(t, http.MethodGet, latexPath(p, "/chapters/intro.tex"), nil)
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&m))
	assert.Equal(t, "\\section{Intro v2}", m["data"].(map[string]any)["content"])

	// 路径校验：..、blocked 扩展
	body, _ = json.Marshal(map[string]any{"path": "../evil.tex", "content": "x"})
	resp = ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
	assert.Equal(t, 400, resp.StatusCode)

	body, _ = json.Marshal(map[string]any{"path": "virus.exe", "content": "x"})
	resp = ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
	assert.Equal(t, 400, resp.StatusCode)

	// rename
	body, _ = json.Marshal(map[string]any{"new_path": "chapters/abstract.tex"})
	resp = ts.Do(t, http.MethodPost, latexPath(p, "/chapters/intro.tex/rename"), body)
	require.Equal(t, 200, resp.StatusCode)
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&m))
	assert.Equal(t, "chapters/abstract.tex", m["data"].(map[string]any)["file_path"])

	// move
	body, _ = json.Marshal(map[string]any{"new_dir": "appendix"})
	resp = ts.Do(t, http.MethodPost, latexPath(p, "/chapters/abstract.tex/move"), body)
	require.Equal(t, 200, resp.StatusCode)
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&m))
	assert.Equal(t, "appendix/abstract.tex", m["data"].(map[string]any)["file_path"])

	// delete
	resp = ts.Do(t, http.MethodDelete, latexPath(p, "/appendix/abstract.tex"), nil)
	require.Equal(t, 200, resp.StatusCode)
	resp = ts.Do(t, http.MethodGet, latexPath(p, "/appendix/abstract.tex"), nil)
	assert.Equal(t, 404, resp.StatusCode)
}

func TestLatexImportCreateIsIdempotentAndRejectsContentConflict(t *testing.T) {
	ts, p := seed(t)
	key := map[string]string{
		"X-PaperSage-Import-Bundle-Id": uuid.NewString(),
		"X-PaperSage-Import-Local-Id":  uuid.NewString(),
	}
	create := func(content string, headers map[string]string) *http.Response {
		t.Helper()
		body, err := json.Marshal(map[string]string{"path": "imported.tex", "content": content})
		require.NoError(t, err)
		return ts.DoWithHeaders(t, http.MethodPost, latexPath(p, "/"), body, headers)
	}
	first := create("\\section{local}", key)
	require.Equal(t, http.StatusOK, first.StatusCode)
	var firstBody map[string]any
	require.NoError(t, json.NewDecoder(first.Body).Decode(&firstBody))
	firstID := firstBody["data"].(map[string]any)["id"]

	retry := create("\\section{local}", key)
	require.Equal(t, http.StatusOK, retry.StatusCode)
	var retryBody map[string]any
	require.NoError(t, json.NewDecoder(retry.Body).Decode(&retryBody))
	assert.Equal(t, firstID, retryBody["data"].(map[string]any)["id"])

	conflict := create("\\section{changed}", key)
	assert.Equal(t, http.StatusConflict, conflict.StatusCode)
	partial := create("partial", map[string]string{"X-PaperSage-Import-Local-Id": uuid.NewString()})
	assert.Equal(t, http.StatusUnprocessableEntity, partial.StatusCode)
	var count int64
	require.NoError(t, ts.DB.Model(&store.LatexFile{}).Where("project_id = ?", p.ID).Count(&count).Error)
	assert.EqualValues(t, 1, count)
}

// 二进制文件：GET 返回裸字节 + inline 头（非 JSON 信封）
func TestBinaryFileRawResponse(t *testing.T) {
	ts, p := seed(t)

	body, _ := json.Marshal(map[string]any{"path": "figs/a.png", "content": "PNGDATA"})
	resp := ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
	require.Equal(t, 200, resp.StatusCode)

	resp = ts.Do(t, http.MethodGet, latexPath(p, "/figs/a.png"), nil)
	require.Equal(t, 200, resp.StatusCode)
	b, _ := io.ReadAll(resp.Body)
	assert.Equal(t, "PNGDATA", string(b), "二进制文件应返回裸字节")
	assert.Contains(t, resp.Header.Get("Content-Disposition"), "inline")

	// raw=true 强制裸响应（文本也是）
	resp = ts.Do(t, http.MethodGet, latexPath(p, "/figs/a.png?raw=true"), nil)
	require.Equal(t, 200, resp.StatusCode)
}

// 文本配置文件必须走 JSON 信封：前端 prepare 按 TEXT_FILE_EXTENSIONS 判定为文本后
// 解析信封，裸文本会导致浏览器编译在创建任务前报「请求失败」。
func TestTextConfigFileReturnsJSONEnvelope(t *testing.T) {
	ts, p := seed(t)
	for _, fp := range []string{"hithesisbook.cfg", "hithesis.ist", "papersage.def"} {
		body, _ := json.Marshal(map[string]any{"path": fp, "content": "%% config"})
		resp := ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
		require.Equal(t, 200, resp.StatusCode, fp)

		resp = ts.Do(t, http.MethodGet, latexPath(p, "/"+fp), nil)
		require.Equal(t, 200, resp.StatusCode, fp)
		var m struct {
			Code int `json:"code"`
			Data struct {
				Content string `json:"content"`
			} `json:"data"`
		}
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&m), "%s must be a JSON envelope: %s", fp, resp.Header.Get("Content-Type"))
		assert.Equal(t, 200, m.Code, fp)
		assert.Equal(t, "%% config", m.Data.Content, fp)

		resp = ts.Do(t, http.MethodGet, latexPath(p, "/"+fp+"?raw=true"), nil)
		require.Equal(t, 200, resp.StatusCode, fp)
		raw, _ := io.ReadAll(resp.Body)
		assert.Equal(t, "%% config", string(raw), fp)
	}
}

func TestFolderRenameAndDelete(t *testing.T) {
	ts, p := seed(t)
	var resp *http.Response
	for _, fp := range []string{"sec/a.tex", "sec/b.tex", "other/c.tex"} {
		body, _ := json.Marshal(map[string]any{"path": fp, "content": "x"})
		resp = ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
		require.Equal(t, 200, resp.StatusCode, fp)
	}

	// rename folder
	body, _ := json.Marshal(map[string]any{"folder_path": "sec", "new_folder": "sections"})
	resp = ts.Do(t, http.MethodPost, latexPath(p, "/folder/rename"), body)
	require.Equal(t, 200, resp.StatusCode)
	var m map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&m))
	d := m["data"].(map[string]any)
	assert.Equal(t, float64(2), d["renamed_count"])
	assert.Equal(t, "sec", d["old_folder"])

	// rename 到已有目录 → 400
	body, _ = json.Marshal(map[string]any{"folder_path": "sections", "new_folder": "other"})
	resp = ts.Do(t, http.MethodPost, latexPath(p, "/folder/rename"), body)
	assert.Equal(t, 400, resp.StatusCode)

	// delete folder（JSON body）
	body, _ = json.Marshal(map[string]any{"folder_path": "sections/"})
	resp = ts.Do(t, http.MethodDelete, latexPath(p, "/folder"), body)
	require.Equal(t, 200, resp.StatusCode)
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&m))
	assert.Equal(t, float64(2), m["data"].(map[string]any)["deleted_count"])

	resp = ts.Do(t, http.MethodGet, latexPath(p, "/"), nil)
	var lm struct {
		Data struct {
			Files []map[string]any `json:"files"`
		} `json:"data"`
	}
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&lm))
	assert.Len(t, lm.Data.Files, 1, "仅剩 other/c.tex")
}

// 回归：逻辑删除不得阻止同名重建。
// 删除走软删除（置 deleted_at），而唯一键 (project_id, file_path) 不区分已删行，
// 判重用的 findByPath 又被软删过滤拦住 → 重建撞唯一键。
func TestDeleteThenRecreateSamePath(t *testing.T) {
	ts, p := seed(t)

	const path = "chapters/recreate.tex"
	body, _ := json.Marshal(map[string]any{"path": path, "content": "v1"})
	resp := ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
	require.Equal(t, 200, resp.StatusCode)

	resp = ts.Do(t, http.MethodDelete, latexPath(p, "/"+path), nil)
	require.Equal(t, 200, resp.StatusCode)

	resp = ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
	require.Equal(t, 200, resp.StatusCode, "删除后应能重建同名文件")

	resp = ts.Do(t, http.MethodGet, latexPath(p, "/"+path), nil)
	require.Equal(t, 200, resp.StatusCode)
	var m map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&m))
	assert.Equal(t, "v1", m["data"].(map[string]any)["content"])
}

// 回归：同一路径可反复删除与重建。
func TestRepeatedDeleteAndRecreate(t *testing.T) {
	ts, p := seed(t)

	const path = "chapters/cycle.tex"
	for i := 0; i < 3; i++ {
		content := "v" + string(rune('1'+i))
		body, _ := json.Marshal(map[string]any{"path": path, "content": content})
		resp := ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
		require.Equal(t, 200, resp.StatusCode, "第 %d 轮创建失败", i+1)

		resp = ts.Do(t, http.MethodDelete, latexPath(p, "/"+path), nil)
		require.Equal(t, 200, resp.StatusCode, "第 %d 轮删除失败", i+1)
	}
}

func TestForeignProjectDenied(t *testing.T) {
	ts := testutil.New(t)
	other := store.User{Username: "latexother", PasswordHash: "x"}
	require.NoError(t, ts.DB.Create(&other).Error)
	p := store.Project{Name: "F", OwnerID: other.ID}
	require.NoError(t, ts.DB.Create(&p).Error)

	resp := ts.Do(t, http.MethodGet, latexPath(p, "/"), nil)
	assert.Equal(t, 404, resp.StatusCode)
}

// PostgreSQL 的 CHAR(64) 会补空格；相同内容再次保存不应被当成变更。
func TestUpdateSameContentWithPaddedHashSkipsWrite(t *testing.T) {
	ts, p := seed(t)
	body, _ := json.Marshal(map[string]any{"path": "main.tex", "content": "ABC"})
	resp := ts.Do(t, http.MethodPost, latexPath(p, "/"), body)
	require.Equal(t, http.StatusOK, resp.StatusCode)

	var f store.LatexFile
	require.NoError(t, ts.DB.Where("project_id = ? AND file_path = ?", p.ID, "main.tex").First(&f).Error)
	require.NotNil(t, f.ContentHash)
	padded := *f.ContentHash + strings.Repeat(" ", 64-len(*f.ContentHash))
	old := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
	require.NoError(t, ts.DB.Model(&f).Updates(map[string]any{"content_hash": padded, "last_saved_at": old}).Error)

	body, _ = json.Marshal(map[string]any{"content": "ABC"})
	resp = ts.Do(t, http.MethodPut, latexPath(p, "/main.tex"), body)
	require.Equal(t, http.StatusOK, resp.StatusCode)

	require.NoError(t, ts.DB.Where("id = ?", f.ID).First(&f).Error)
	assert.True(t, f.LastSavedAt.Equal(old), "内容未变时不应重写文件")
}
