package latex_test

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/latex"
	"github.com/0verL1nk/GraduateProject/server/internal/testutil"
)

// 新建项目骨架：两个场景都必须下发中文起始骨架，且保留可被「检查完善」识别的占位文字。
func TestTemplateForScenario(t *testing.T) {
	thesis := latex.TemplateForScenario("undergraduate_thesis")
	assert.Contains(t, thesis, `\documentclass[UTF8,a4paper,12pt]{ctexart}`)
	assert.Contains(t, thesis, `\section{绪论}`)
	assert.Contains(t, thesis, `\section{总结与展望}`)
	for _, marker := range []string{"论文标题", "作者姓名", "从这里开始撰写"} {
		assert.Contains(t, thesis, marker)
	}
	assert.NotContains(t, thesis, "New Project")
	assert.NotContains(t, thesis, "Write your content here.")

	paper := latex.TemplateForScenario("intro_paper")
	assert.NotEqual(t, thesis, paper)
	assert.Contains(t, paper, `\section{引言}`)
	assert.Contains(t, paper, `\section{结论}`)
	assert.NotContains(t, paper, `\section{绪论}`)
	for _, marker := range []string{"论文标题", "作者姓名", "从这里开始撰写"} {
		assert.Contains(t, paper, marker)
	}

	// 未知/空场景回退到本科毕业论文骨架。
	assert.Equal(t, thesis, latex.TemplateForScenario(""))
	assert.Equal(t, thesis, latex.TemplateForScenario("unknown"))
}

func TestProjectCreationSeedsScenarioTemplate(t *testing.T) {
	ts := testutil.New(t)
	body, err := json.Marshal(map[string]any{"name": "学术小论文模板", "scenario": "intro_paper"})
	require.NoError(t, err)
	resp := ts.Do(t, http.MethodPost, "/api/v1/projects/", body)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	var created struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&created))
	require.NotEmpty(t, created.Data.ID)

	resp = ts.Do(t, http.MethodGet, "/api/v1/projects/"+created.Data.ID+"/latex-files/main.tex", nil)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	var file struct {
		Data struct {
			Content string `json:"content"`
		} `json:"data"`
	}
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&file))
	assert.Contains(t, file.Data.Content, `\section{引言}`)
	assert.Contains(t, file.Data.Content, "论文标题")
	assert.NotContains(t, file.Data.Content, "New Project")
}
