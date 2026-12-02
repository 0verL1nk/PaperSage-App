// Package scenario 是两套论文场景（本科毕业论文 / 入门级学术小论文）的唯一真源：
// 新建项目时下发哪些文件、章节结构、占位文字与结构检查规则只在这里定义一次。
// 语义检查维度归 review.DimensionsFor，规范条目归 norms，本包不复制它们。
package scenario

import "github.com/0verL1nk/GraduateProject/server/internal/store"

// TemplateFile 是新建项目时写入的一个文件。
type TemplateFile struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// Section 描述场景期望的章节；FilePath 指向该章节的稿件文件。
type Section struct {
	ID             string `json:"id"`
	Title          string `json:"title"`
	Responsibility string `json:"responsibility"`
	FilePath       string `json:"filePath,omitempty"`
	Required       bool   `json:"required"`
	Order          int    `json:"order"`
}

// CheckRules 是确定性结构检查的判据，全部由数据驱动，消费方不写场景分支。
type CheckRules struct {
	// DeliveryChain 是必须在项目里落地且有正文的交付链文件（本科：设计→实现→测试）。
	DeliveryChain []string `json:"deliveryChain,omitempty"`
	// MaxTopLevelSections 为 0 表示不限制一级章节数。
	MaxTopLevelSections int  `json:"maxTopLevelSections"`
	RequireAbstract     bool `json:"requireAbstract"`
	RequireKeywords     bool `json:"requireKeywords"`
	RequireBibliography bool `json:"requireBibliography"`
}

// Profile 是一套论文场景的完整默认配置。
type Profile struct {
	Key                    string         `json:"key"`
	Version                string         `json:"version"`
	Label                  string         `json:"label"`
	Summary                string         `json:"summary"`
	Template               []TemplateFile `json:"-"`
	Placeholders           []string       `json:"placeholders"`
	Sections               []Section      `json:"sections"`
	Checks                 CheckRules     `json:"checks"`
	RecommendedNormPackKey string         `json:"recommendedNormPackKey"`
}

var undergraduateSections = []Section{
	{ID: "abstract", Title: "摘要与关键词", Responsibility: "研究目的、方法、主要结果与结论；关键词 3–5 个。", FilePath: "front/abstract.tex", Required: true, Order: 1},
	{ID: "introduction", Title: "第 1 章 绪论", Responsibility: "背景与意义、国内外研究现状、研究内容与论文结构。", FilePath: "sections/01-introduction.tex", Required: true, Order: 2},
	{ID: "related_work", Title: "第 2 章 相关技术与理论基础", Responsibility: "支撑本课题的理论、技术与工具。", FilePath: "sections/02-related-work.tex", Required: true, Order: 3},
	{ID: "design", Title: "第 3 章 系统需求与总体设计", Responsibility: "需求分析、总体架构、模块与数据设计。", FilePath: "sections/03-design.tex", Required: true, Order: 4},
	{ID: "implementation", Title: "第 4 章 系统实现", Responsibility: "关键模块实现与关键技术问题。", FilePath: "sections/04-implementation.tex", Required: true, Order: 5},
	{ID: "evaluation", Title: "第 5 章 系统测试与结果分析", Responsibility: "测试环境、用例、结果与对比。", FilePath: "sections/05-evaluation.tex", Required: true, Order: 6},
	{ID: "conclusion", Title: "第 6 章 结论与展望", Responsibility: "回答研究问题、总结不足与后续工作。", FilePath: "sections/06-conclusion.tex", Required: true, Order: 7},
	{ID: "references", Title: "参考文献", Responsibility: "BibTeX 文献库。", FilePath: "back/references.bib", Required: true, Order: 8},
	{ID: "acknowledgements", Title: "致谢", Responsibility: "致谢。", FilePath: "back/acknowledgements.tex", Required: true, Order: 9},
}

var introPaperSections = []Section{
	{ID: "abstract", Title: "摘要与关键词", Responsibility: "目的、方法、主要结果与结论；关键词 3–5 个。", FilePath: "front/abstract.tex", Required: true, Order: 1},
	{ID: "introduction", Title: "1 引言", Responsibility: "研究背景、问题缺口与本文贡献。", FilePath: "sections/01-introduction.tex", Required: true, Order: 2},
	{ID: "method", Title: "2 方法", Responsibility: "方法、模型或系统设计。", FilePath: "sections/02-method.tex", Required: true, Order: 3},
	{ID: "results_discussion", Title: "3 结果与讨论", Responsibility: "实验设置、结果、分析与局限。", FilePath: "sections/03-results-discussion.tex", Required: true, Order: 4},
	{ID: "conclusion", Title: "4 结论", Responsibility: "回答引言问题、总结发现与后续工作。", FilePath: "sections/04-conclusion.tex", Required: true, Order: 5},
	{ID: "references", Title: "参考文献", Responsibility: "BibTeX 文献库。", FilePath: "back/references.bib", Required: true, Order: 6},
}

const undergraduateMain = `% !TEX program = xelatex
\documentclass[UTF8,a4paper,12pt]{ctexart}
\usepackage{geometry}
\geometry{margin=2.5cm}
\usepackage{graphicx}
\usepackage{booktabs}
\title{论文标题}
\author{作者姓名}
\date{\today}

\begin{document}

\maketitle

\input{front/abstract}

\tableofcontents
\newpage

\input{sections/01-introduction}
\input{sections/02-related-work}
\input{sections/03-design}
\input{sections/04-implementation}
\input{sections/05-evaluation}
\input{sections/06-conclusion}

\bibliographystyle{plain}
\bibliography{back/references}

\input{back/acknowledgements}

\end{document}
`

const introPaperMain = `% !TEX program = xelatex
\documentclass[UTF8,a4paper,12pt]{ctexart}
\usepackage{geometry}
\geometry{margin=2.5cm}
\usepackage{graphicx}
\usepackage{booktabs}
\title{论文标题}
\author{作者姓名}
\date{\today}

\begin{document}

\maketitle

\input{front/abstract}

\input{sections/01-introduction}
\input{sections/02-method}
\input{sections/03-results-discussion}
\input{sections/04-conclusion}

\bibliographystyle{plain}
\bibliography{back/references}

\end{document}
`

const abstractFile = `\begin{abstract}
请在此撰写摘要：研究目的、方法、主要结果与结论。
\end{abstract}

\noindent\textbf{关键词：}关键词一；关键词二；关键词三
`

const referencesBib = `@misc{example2026,
  author = {示例作者},
  title  = {示例文献，请替换为真实文献},
  year   = {2026}
}
`

func sectionFile(title, body string) string {
	return "\\section{" + title + "}\n" + body + "\n"
}

var undergraduateTemplate = []TemplateFile{
	{Path: "main.tex", Content: undergraduateMain},
	{Path: "front/abstract.tex", Content: abstractFile},
	{Path: "sections/01-introduction.tex", Content: sectionFile("绪论", "请在此撰写「绪论」的内容，完成后删除本提示。\n\n本节示例引用：\\cite{example2026}（请替换为真实文献）。\n\n\\subsection{研究背景与意义}\n\n\\subsection{国内外研究现状}\n\n\\subsection{研究内容与论文结构}")},
	{Path: "sections/02-related-work.tex", Content: sectionFile("相关技术与理论基础", "请在此撰写「相关技术与理论基础」的内容，完成后删除本提示。")},
	{Path: "sections/03-design.tex", Content: sectionFile("系统需求与总体设计", "请在此撰写「系统需求与总体设计」的内容，完成后删除本提示。")},
	{Path: "sections/04-implementation.tex", Content: sectionFile("系统实现", "请在此撰写「系统实现」的内容，完成后删除本提示。")},
	{Path: "sections/05-evaluation.tex", Content: sectionFile("系统测试与结果分析", "请在此撰写「系统测试与结果分析」的内容，完成后删除本提示。")},
	{Path: "sections/06-conclusion.tex", Content: sectionFile("结论与展望", "请在此撰写「结论与展望」的内容，完成后删除本提示。")},
	{Path: "back/references.bib", Content: referencesBib},
	{Path: "back/acknowledgements.tex", Content: "\\section*{致谢}\n请在此撰写致谢内容，完成后删除本提示。\n"},
}

var introPaperTemplate = []TemplateFile{
	{Path: "main.tex", Content: introPaperMain},
	{Path: "front/abstract.tex", Content: abstractFile},
	{Path: "sections/01-introduction.tex", Content: sectionFile("引言", "请在此撰写「引言」的内容，完成后删除本提示。\n\n本节示例引用：\\cite{example2026}（请替换为真实文献）。")},
	{Path: "sections/02-method.tex", Content: sectionFile("方法", "请在此撰写「方法」的内容，完成后删除本提示。")},
	{Path: "sections/03-results-discussion.tex", Content: sectionFile("结果与讨论", "请在此撰写「结果与讨论」的内容，完成后删除本提示。")},
	{Path: "sections/04-conclusion.tex", Content: sectionFile("结论", "请在此撰写「结论」的内容，完成后删除本提示。")},
	{Path: "back/references.bib", Content: referencesBib},
}

var profiles = []Profile{
	{
		Key:          store.ScenarioUndergraduateThesis,
		Version:      "undergraduate-system-v1",
		Label:        "本科毕业论文",
		Summary:      "将创建 10 个文件：摘要、6 章正文、参考文献、致谢",
		Template:     undergraduateTemplate,
		Placeholders: []string{"论文标题", "作者姓名", "请在此撰写", "关键词一"},
		Sections:     undergraduateSections,
		Checks: CheckRules{
			DeliveryChain:       []string{"sections/03-design.tex", "sections/04-implementation.tex", "sections/05-evaluation.tex"},
			MaxTopLevelSections: 0,
			RequireAbstract:     true,
			RequireKeywords:     true,
			RequireBibliography: true,
		},
		RecommendedNormPackKey: "cn-undergrad-thesis-general-2026",
	},
	{
		Key:          store.ScenarioIntroPaper,
		Version:      "intro-paper-v1",
		Label:        "入门级学术小论文",
		Summary:      "将创建 7 个文件：摘要、4 章正文、参考文献",
		Template:     introPaperTemplate,
		Placeholders: []string{"论文标题", "作者姓名", "请在此撰写", "关键词一"},
		Sections:     introPaperSections,
		Checks: CheckRules{
			MaxTopLevelSections: 6,
			RequireAbstract:     true,
			RequireKeywords:     true,
			RequireBibliography: true,
		},
		RecommendedNormPackKey: "cn-intro-paper-general-2026",
	},
}

// All 返回全部场景配置（只读，调用方不得修改）。
func All() []Profile { return profiles }

// Get 按 key 取场景；未知 key 返回 false。
func Get(key string) (Profile, bool) {
	for _, p := range profiles {
		if p.Key == key {
			return p, true
		}
	}
	return Profile{}, false
}

// Default 返回未知场景时的兜底配置（本科毕业论文）。
func Default() Profile { return profiles[0] }
