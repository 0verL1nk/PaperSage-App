package latex_test

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/testutil"
)

type createdProject struct {
	Data struct {
		ID string `json:"id"`
	} `json:"data"`
}

type listedFiles struct {
	Data struct {
		Files []struct {
			FilePath string `json:"file_path"`
		} `json:"files"`
	} `json:"data"`
}

func createProject(t *testing.T, ts *testutil.TestServer, scenario string) string {
	t.Helper()
	body, err := json.Marshal(map[string]any{"name": "场景骨架-" + scenario, "scenario": scenario})
	require.NoError(t, err)
	resp := ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	var created createdProject
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&created))
	require.NotEmpty(t, created.Data.ID)
	return created.Data.ID
}

func listProjectFiles(t *testing.T, ts *testutil.TestServer, projectID string) []string {
	t.Helper()
	resp := ts.Do(t, http.MethodGet, "/api/v1/projects/"+projectID+"/latex-files", nil)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	var files listedFiles
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&files))
	paths := make([]string, 0, len(files.Data.Files))
	for _, file := range files.Data.Files {
		paths = append(paths, file.FilePath)
	}
	return paths
}

// 新建项目必须按场景物化各自的章节骨架：本科 10 个文件，小论文 7 个文件。
func TestProjectCreationSeedsScenarioSkeletons(t *testing.T) {
	ts := testutil.New(t)

	thesisID := createProject(t, ts, "undergraduate_thesis")
	thesisFiles := listProjectFiles(t, ts, thesisID)
	assert.Len(t, thesisFiles, 10)
	assert.Contains(t, thesisFiles, "main.tex")
	assert.Contains(t, thesisFiles, "front/abstract.tex")
	assert.Contains(t, thesisFiles, "sections/03-design.tex")
	assert.Contains(t, thesisFiles, "sections/05-evaluation.tex")
	assert.Contains(t, thesisFiles, "back/references.bib")
	assert.Contains(t, thesisFiles, "back/acknowledgements.tex")

	paperID := createProject(t, ts, "intro_paper")
	paperFiles := listProjectFiles(t, ts, paperID)
	assert.Len(t, paperFiles, 7)
	assert.Contains(t, paperFiles, "sections/02-method.tex")
	assert.Contains(t, paperFiles, "sections/04-conclusion.tex")
	assert.NotContains(t, paperFiles, "sections/03-design.tex")

	resp := ts.Do(t, http.MethodGet, "/api/v1/projects/"+thesisID+"/latex-files/main.tex", nil)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	var file struct {
		Data struct {
			Content string `json:"content"`
		} `json:"data"`
	}
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&file))
	assert.Contains(t, file.Data.Content, `\input{sections/03-design}`)
	assert.Contains(t, file.Data.Content, "论文标题")
}
