package norms

import (
	"strings"

	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
)

// 适用章节的固定中文枚举（HELE-119 v3.3）。
//
// 写入侧只接受这些值（可经确定性别名映射），未识别值直接 400；
// 读取侧把历史未知值归入「正文」。这是确定性归一化，不做语义猜测：
// 匹配方式是去空白、转小写后的精确别名命中，不做前缀/关键词/正则推断。
const (
	SectionAbstract    = "摘要"
	SectionIntro       = "引言"
	SectionRelatedWork = "相关工作"
	SectionMethod      = "方法"
	SectionExperiment  = "实验"
	SectionConclusion  = "结论"
	SectionReferences  = "参考文献"
	SectionBody        = "正文"
)

// AllSections 是允许值的稳定顺序，用于错误信息与文档。
var AllSections = []string{
	SectionAbstract, SectionIntro, SectionRelatedWork, SectionMethod,
	SectionExperiment, SectionConclusion, SectionReferences, SectionBody,
}

// sectionAliases 只收明确同义的说法；键是 ToLower(TrimSpace(原值))。
var sectionAliases = map[string]string{
	"摘要": SectionAbstract, "中文摘要": SectionAbstract, "英文摘要": SectionAbstract,
	"abstract": SectionAbstract, "概要": SectionAbstract, "内容摘要": SectionAbstract,

	"引言": SectionIntro, "绪论": SectionIntro, "前言": SectionIntro,
	"导论": SectionIntro, "introduction": SectionIntro,

	"相关工作": SectionRelatedWork, "相关研究": SectionRelatedWork, "文献综述": SectionRelatedWork,
	"研究现状": SectionRelatedWork, "related work": SectionRelatedWork, "related works": SectionRelatedWork,

	"方法": SectionMethod, "研究方法": SectionMethod, "方法论": SectionMethod,
	"材料与方法": SectionMethod, "method": SectionMethod, "methods": SectionMethod,
	"methodology": SectionMethod,

	"实验": SectionExperiment, "实验与结果": SectionExperiment, "实验结果": SectionExperiment,
	"实验与分析": SectionExperiment, "结果": SectionExperiment, "结果与分析": SectionExperiment,
	"experiment": SectionExperiment, "experiments": SectionExperiment,

	"结论": SectionConclusion, "总结": SectionConclusion, "结论与展望": SectionConclusion,
	"总结与展望": SectionConclusion, "conclusion": SectionConclusion, "conclusions": SectionConclusion,

	"参考文献": SectionReferences, "引用文献": SectionReferences,
	"references": SectionReferences, "bibliography": SectionReferences,

	"正文": SectionBody, "主体": SectionBody, "全文": SectionBody,
	"full text": SectionBody, "main text": SectionBody, "body": SectionBody,
}

func lookupSection(raw string) (string, bool) {
	key := strings.ToLower(strings.TrimSpace(raw))
	canonical, ok := sectionAliases[key]
	return canonical, ok
}

// NormalizeSections 把写入值确定性映射到固定枚举；任何未识别值都报 400 并列出允许值。
func NormalizeSections(items []string) ([]string, error) {
	out := make([]string, 0, len(items))
	seen := map[string]bool{}
	for _, item := range items {
		if strings.TrimSpace(item) == "" {
			continue
		}
		canonical, ok := lookupSection(item)
		if !ok {
			return nil, httpapi.BadRequest("适用章节「" + strings.TrimSpace(item) + "」不在允许范围；只支持：" + strings.Join(AllSections, "、"))
		}
		if seen[canonical] {
			continue
		}
		seen[canonical] = true
		out = append(out, canonical)
	}
	if len(out) > maxSectionsPerEntry {
		return nil, httpapi.BadRequest("适用章节数量超过上限")
	}
	return out, nil
}

// ResolveSections 归一化历史存量值供读取侧过滤：已知别名映射到枚举，
// 未识别值归入「正文」，不影响原文展示。
func ResolveSections(items []string) []string {
	out := make([]string, 0, len(items))
	seen := map[string]bool{}
	for _, item := range items {
		if strings.TrimSpace(item) == "" {
			continue
		}
		canonical, ok := lookupSection(item)
		if !ok {
			canonical = SectionBody
		}
		if seen[canonical] {
			continue
		}
		seen[canonical] = true
		out = append(out, canonical)
	}
	return out
}

// DeriveSection 用标题别名表确定性推导章节类型：只做去空白、转小写后的
// 精确别名命中，不做前缀/关键词/正则推断。推不出返回空串，由调用方决定默认值。
func DeriveSection(title string) string {
	canonical, _ := lookupSection(title)
	return canonical
}
