package agent

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/0verL1nk/GraduateProject/server/internal/norms"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

func contextFixture(t *testing.T, entries []norms.Entry) (*Service, store.UUID) {
	t.Helper()
	svc, _, pid := promptFixture(t, fakeNorms{entries: entries})
	return svc, pid
}

func norm(code, binding string, sections ...string) norms.Entry {
	return norms.Entry{
		ID: code, Code: code, Version: 1, Binding: binding,
		Title: "条款 " + code, Rule: "规则原文 " + code, Category: "结构", Source: "来源 " + code,
		Sections: sections,
	}
}

// 验收 #1：编辑「引言」注入全部 must + 命中引言/正文的 should/recommended；
// 换到「结论」时集合随之变化；must 永远在。
func TestBuildContextTrimsNormsBySection(t *testing.T) {
	svc, pid := contextFixture(t, []norms.Entry{
		norm("M1", store.NormBindingMust, norms.SectionIntro),
		norm("M2", store.NormBindingMust, norms.SectionConclusion),
		norm("S-INTRO", store.NormBindingShould, norms.SectionIntro),
		norm("S-BODY", store.NormBindingShould, norms.SectionBody),
		norm("S-CONC", store.NormBindingShould, norms.SectionConclusion),
		norm("R-BODY", store.NormBindingRecommended, norms.SectionBody),
	})

	intro := svc.BuildContext(context.Background(), ContextInput{ProjectID: pid, Section: norms.SectionIntro})
	assert.Contains(t, intro.L1, "[N-M1@v1]")
	assert.Contains(t, intro.L1, "[N-M2@v1]", "must 与章节无关，必须全部注入")
	assert.Contains(t, intro.L3, "[N-S-INTRO@v1]")
	assert.Contains(t, intro.L3, "[N-S-BODY@v1]", "正文条款适用于任意正文章节")
	assert.Contains(t, intro.L3, "[N-R-BODY@v1]")
	assert.NotContains(t, intro.L3, "[N-S-CONC@v1]", "结论专属条款不得注入引言")

	conclusion := svc.BuildContext(context.Background(), ContextInput{ProjectID: pid, Section: norms.SectionConclusion})
	assert.Contains(t, conclusion.L1, "[N-M1@v1]")
	assert.Contains(t, conclusion.L1, "[N-M2@v1]")
	assert.Contains(t, conclusion.L3, "[N-S-CONC@v1]")
	assert.NotContains(t, conclusion.L3, "[N-S-INTRO@v1]")
}

// 验收 #2：同输入两次构建，L1+L2 逐字节一致（静态前缀稳定）；只有动态尾部可变。
func TestBuildContextPrefixIsByteStable(t *testing.T) {
	svc, pid := contextFixture(t, []norms.Entry{
		norm("M1", store.NormBindingMust, norms.SectionBody),
		norm("S1", store.NormBindingShould, norms.SectionBody),
	})
	in := ContextInput{ProjectID: pid, Section: norms.SectionBody}
	first := svc.BuildContext(context.Background(), in)
	second := svc.BuildContext(context.Background(), in)
	assert.Equal(t, first.L1, second.L1)
	assert.Equal(t, first.L2, second.L2)
	assert.Equal(t, first.L1+first.L2, second.L1+second.L2)

	// 换章节只允许动态尾部变化，L1/L2 必须保持一致。
	other := svc.BuildContext(context.Background(), ContextInput{ProjectID: pid, Section: norms.SectionIntro})
	assert.Equal(t, first.L1, other.L1)
	assert.Equal(t, first.L2, other.L2)

	focus := svc.BuildContext(context.Background(), ContextInput{ProjectID: pid, Section: norms.SectionBody, Focus: "本段文字"})
	assert.Contains(t, focus.L3, "本段文字")
	assert.Equal(t, first.L1, focus.L1)
}

// 预算裁剪：先丢 recommended，再丢 should，绝不丢 must；被丢项留索引与总数。
func TestBuildContextTrimsDynamicByBudget(t *testing.T) {
	entries := []norms.Entry{norm("M1", store.NormBindingMust, norms.SectionBody)}
	// 撑爆 L3 预算：大量 should + recommended。
	for i := 0; i < 200; i++ {
		entries = append(entries, norms.Entry{
			ID: fmt.Sprintf("S%03d", i), Code: fmt.Sprintf("S%03d", i), Version: 1,
			Binding: store.NormBindingShould, Title: "标题", Rule: strings.Repeat("冗长规则说明", 6),
			Category: "结构", Sections: []string{norms.SectionBody},
		})
	}
	entries = append(entries, norms.Entry{
		ID: "R1", Code: "R1", Version: 1, Binding: store.NormBindingRecommended,
		Title: "推荐条款", Rule: strings.Repeat("推荐规则说明。", 200), Category: "语言", Sections: []string{norms.SectionBody},
	})
	svc, pid := contextFixture(t, entries)
	got := svc.BuildContext(context.Background(), ContextInput{ProjectID: pid, Section: norms.SectionBody})

	assert.Contains(t, got.L1, "[N-M1@v1]", "must 永不丢弃")
	keptPart, _, _ := strings.Cut(got.L3, "因上下文预算未展开")
	assert.NotContains(t, keptPart, "[N-R1@v1]", "recommended 必须最先被丢弃（只会出现在被丢弃索引里）")
	assert.Contains(t, got.L3, "[N-R1@v1]")
	assert.Contains(t, got.L3, "因上下文预算未展开")
	assert.Contains(t, got.L3, "list_adopted_norms")
	assert.Greater(t, got.DroppedCount, 0)
}

// 未定位章节时只注入 must，不把任何 should/recommended 塞进上下文。
func TestBuildContextNoSectionInjectsOnlyMust(t *testing.T) {
	svc, pid := contextFixture(t, []norms.Entry{
		norm("M1", store.NormBindingMust, norms.SectionBody),
		norm("S1", store.NormBindingShould, norms.SectionIntro),
	})
	got := svc.BuildContext(context.Background(), ContextInput{ProjectID: pid})
	assert.Contains(t, got.L1, "[N-M1@v1]")
	assert.NotContains(t, got.L3, "[N-S1@v1]")
}

func TestSectionTypeFor(t *testing.T) {
	cases := map[string]string{
		"引言":              norms.SectionIntro,
		"绪论 / 研究背景":       norms.SectionIntro,
		"第三章/方法":          norms.SectionMethod,
		"实验与结果":           norms.SectionExperiment,
		"chapters/引言.tex": "",
		"随便写写":            "",
		"":                "",
	}
	for path, want := range cases {
		assert.Equal(t, want, sectionTypeFor(path), "path=%q", path)
	}
}
