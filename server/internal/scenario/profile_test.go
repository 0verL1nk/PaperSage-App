package scenario_test

import (
	"encoding/json"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/scenario"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// 场景配置是模板、章节与结构检查的唯一真源：任何不变量漂移都会让新建项目与检查对不上。
func TestProfilesAreConsistent(t *testing.T) {
	profiles := scenario.All()
	require.Len(t, profiles, 2)

	for _, profile := range profiles {
		t.Run(profile.Key, func(t *testing.T) {
			templatePaths := make(map[string]string, len(profile.Template))
			for _, file := range profile.Template {
				require.NotEmpty(t, file.Path)
				require.NotEmpty(t, file.Content)
				templatePaths[file.Path] = file.Content
			}

			sectionIDs := make(map[string]bool, len(profile.Sections))
			for _, section := range profile.Sections {
				require.False(t, sectionIDs[section.ID], "duplicate section id %s", section.ID)
				sectionIDs[section.ID] = true
				if !section.Required {
					continue
				}
				require.NotEmpty(t, section.FilePath, "required section %s needs filePath", section.ID)
				assert.Contains(t, templatePaths, section.FilePath)
			}

			for _, placeholder := range profile.Placeholders {
				found := false
				for _, content := range templatePaths {
					if strings.Contains(content, placeholder) {
						found = true
						break
					}
				}
				assert.True(t, found, "placeholder %q must appear in a template file", placeholder)
			}

			main, ok := templatePaths["main.tex"]
			require.True(t, ok)
			for _, target := range inputTargets(main) {
				_, exists := templatePaths[target]
				assert.True(t, exists, "main.tex inputs missing template file %s", target)
			}

			for _, path := range profile.Checks.DeliveryChain {
				_, exists := templatePaths[path]
				assert.True(t, exists, "delivery chain file %s must be part of the template", path)
			}
		})
	}
}

// 新建项目必须能直接编译出 PDF：模板里的 \bibliography 必须有至少一个能命中的 \cite，
// 否则 BibTeX 不生成 .bbl，首次编译会整次失败（HELE-48 体验走查 B1）。
func TestTemplatesCiteBundledReferences(t *testing.T) {
	citeRe := regexp.MustCompile(`\\cite\{([^}]+)\}`)
	keyRe := regexp.MustCompile(`@\w+\{([^,]+),`)
	for _, profile := range scenario.All() {
		cites := map[string]bool{}
		bibKeys := map[string]bool{}
		for _, file := range profile.Template {
			switch {
			case strings.HasSuffix(file.Path, ".tex"):
				for _, match := range citeRe.FindAllStringSubmatch(file.Content, -1) {
					for _, key := range strings.Split(match[1], ",") {
						cites[strings.TrimSpace(key)] = true
					}
				}
			case strings.HasSuffix(file.Path, ".bib"):
				for _, match := range keyRe.FindAllStringSubmatch(file.Content, -1) {
					bibKeys[strings.TrimSpace(match[1])] = true
				}
			}
		}
		matched := false
		for key := range cites {
			if bibKeys[key] {
				matched = true
				break
			}
		}
		assert.True(t, matched, "%s 的模板没有任何能命中的 \\cite，首次编译会因 BibTeX 不生成 .bbl 而失败", profile.Key)
	}
}

func TestProfilesAreScenarioDistinct(t *testing.T) {
	thesis, ok := scenario.Get(store.ScenarioUndergraduateThesis)
	require.True(t, ok)
	assert.Len(t, thesis.Template, 10)
	assert.NotEmpty(t, thesis.Checks.DeliveryChain)
	assert.Zero(t, thesis.Checks.MaxTopLevelSections)

	paper, ok := scenario.Get(store.ScenarioIntroPaper)
	require.True(t, ok)
	assert.Len(t, paper.Template, 7)
	assert.Empty(t, paper.Checks.DeliveryChain)
	assert.Equal(t, 6, paper.Checks.MaxTopLevelSections)

	assert.Equal(t, "cn-undergrad-thesis-general-2026", thesis.RecommendedNormPackKey)
	assert.Equal(t, "cn-intro-paper-general-2026", paper.RecommendedNormPackKey)

	_, ok = scenario.Get("unknown")
	assert.False(t, ok)
	assert.Equal(t, thesis.Key, scenario.Default().Key)
}

// 公开接口只暴露骨架结构，不返回模板正文，避免前端再抄一份模板。
func TestProfileJSONOmitsTemplateBody(t *testing.T) {
	payload, err := json.Marshal(scenario.Default())
	require.NoError(t, err)
	assert.NotContains(t, string(payload), "documentclass")
	assert.Contains(t, string(payload), "sections")
	assert.Contains(t, string(payload), "placeholders")
}

// inputTargets 从 main.tex 提取 \input 目标，补全省略的 .tex。
func inputTargets(main string) []string {
	var out []string
	for _, line := range strings.Split(main, "\n") {
		trimmed := strings.TrimSpace(line)
		if !strings.HasPrefix(trimmed, `\input{`) {
			continue
		}
		target := strings.TrimSuffix(strings.TrimPrefix(trimmed, `\input{`), "}")
		if !strings.Contains(target, ".") {
			target += ".tex"
		}
		out = append(out, target)
	}
	return out
}
