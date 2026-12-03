package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/0verL1nk/GraduateProject/server/internal/scenario"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

func seedPaths(files []seedFile) map[string]string {
	out := make(map[string]string, len(files))
	for _, file := range files {
		out[file.path] = file.content
	}
	return out
}

func planPaths(payload []byte) map[string]bool {
	var plan struct {
		Sections []struct {
			FilePath *string `json:"filePath"`
		} `json:"sections"`
	}
	if err := json.Unmarshal(payload, &plan); err != nil {
		return map[string]bool{}
	}
	out := map[string]bool{}
	for _, section := range plan.Sections {
		if section.FilePath != nil {
			out[*section.FilePath] = true
		}
	}
	return out
}

// 固定案例必须与场景 Profile 同源：文件清单一致、计划覆盖全部稿件章节。
func TestFixedCasesMatchScenarioSkeleton(t *testing.T) {
	cases := []struct {
		key   string
		files []seedFile
		plan  []byte
	}{
		{store.ScenarioUndergraduateThesis, reviewFileSeed(), reviewPlanPayload(uuid.Nil)},
		{store.ScenarioIntroPaper, introPaperFileSeed(), introPaperPlanPayload()},
	}
	for _, tc := range cases {
		profile, ok := scenario.Get(tc.key)
		if !ok {
			t.Fatalf("scenario %q not registered", tc.key)
		}
		paths := seedPaths(tc.files)
		for _, template := range profile.Template {
			if _, exists := paths[template.Path]; !exists {
				t.Errorf("%s: seed missing template file %s", tc.key, template.Path)
			}
		}
		for _, section := range profile.Sections {
			if section.Required && section.FilePath != "" {
				if _, exists := paths[section.FilePath]; !exists {
					t.Errorf("%s: seed missing required section file %s", tc.key, section.FilePath)
				}
			}
		}
		planned := planPaths(tc.plan)
		for _, section := range profile.Sections {
			if !section.Required || !strings.HasSuffix(section.FilePath, ".tex") {
				continue
			}
			if !planned[section.FilePath] {
				t.Errorf("%s: adopted plan does not cover %s", tc.key, section.FilePath)
			}
		}
		if len(paths) != len(tc.files) {
			t.Errorf("%s: duplicate seed file paths", tc.key)
		}
	}
}

// 固定案例的价值在于能被真实模型跑出专属问题；植入点漂移就等于演示失效。
func TestFixedCasesKeepPlantedGaps(t *testing.T) {
	thesis := seedPaths(reviewFileSeed())
	expectContains := func(path, want string) {
		t.Helper()
		if !strings.Contains(thesis[path], want) {
			t.Errorf("%s should contain %q", path, want)
		}
	}
	expectContains("sections/03-design.tex", "三种用户角色")
	expectContains("sections/04-implementation.tex", "两种用户角色")
	expectContains("sections/05-evaluation.tex", "未测试教师角色")
	expectContains("sections/06-conclusion.tex", "三个目标均已实现")
	expectContains("sections/05-evaluation.tex", "120 份")
	expectContains("sections/06-conclusion.tex", "200 份")
	expectContains("sections/06-conclusion.tex", `\cite{missing2024}`)
	expectContains("back/acknowledgements.tex", "请在此撰写")

	paper := seedPaths(introPaperFileSeed())
	if !strings.Contains(paper["sections/01-introduction.tex"], "三项贡献") {
		t.Error("intro paper should claim three contributions")
	}
	if !strings.Contains(paper["sections/02-method.tex"], "第二项贡献") {
		t.Error("intro paper method should only cover two contributions")
	}
	if strings.Contains(paper["sections/02-method.tex"], "第三项贡献") {
		t.Error("intro paper method must not cover the third claimed contribution")
	}
	if !strings.Contains(paper["front/abstract.tex"], "15\\%") || !strings.Contains(paper["sections/03-results-discussion.tex"], "8\\%") {
		t.Error("intro paper should keep the abstract/result number mismatch")
	}
}
