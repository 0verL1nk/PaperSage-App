package latex

import (
	"context"

	"github.com/google/uuid"
)

// 项目创建时按场景下发的 main.tex 起始骨架。
// 两份骨架都保留「论文标题 / 作者姓名 / 从这里开始撰写」占位文字，
// 前端「检查完善」与秒级体检据此提示用户替换成真实内容。

const undergraduateThesisTemplate = `% !TEX program = xelatex
\documentclass[UTF8,a4paper,12pt]{ctexart}
\usepackage{geometry}
\geometry{margin=2.5cm}
\title{论文标题}
\author{作者姓名}
\date{\today}

\begin{document}

\maketitle

\begin{abstract}
请在这里概述研究背景、研究方法、主要结果与结论。
\end{abstract}

\noindent\textbf{关键词：}关键词一；关键词二；关键词三

\section{绪论}
从这里开始撰写。

\subsection{研究背景与意义}

\subsection{国内外研究现状}

\subsection{研究内容与论文结构}

\section{相关理论与技术基础}

\section{研究方法与设计}

\section{实验与结果分析}

\section{总结与展望}

% 参考文献：请替换为真实文献后取消注释
% \begin{thebibliography}{9}
% \bibitem{ref1} 作者. 题名. 期刊, 年份.
% \end{thebibliography}

\end{document}
`

const introPaperTemplate = `% !TEX program = xelatex
\documentclass[UTF8,a4paper,12pt]{ctexart}
\usepackage{geometry}
\geometry{margin=2.5cm}
\title{论文标题}
\author{作者姓名}
\date{\today}

\begin{document}

\maketitle

\begin{abstract}
请在这里用一段话概括论点、论证思路与结论。
\end{abstract}

\noindent\textbf{关键词：}关键词一；关键词二；关键词三

\section{引言}
从这里开始撰写。

\section{相关研究}

\section{分析与论证}

\section{结论}

% 参考文献：请替换为真实文献后取消注释
% \begin{thebibliography}{9}
% \bibitem{ref1} 作者. 题名. 期刊, 年份.
% \end{thebibliography}

\end{document}
`

// TemplateForScenario 返回场景对应的起始骨架；未知场景回退为本科毕业论文。
func TemplateForScenario(scenario string) string {
	if scenario == "intro_paper" {
		return introPaperTemplate
	}
	return undergraduateThesisTemplate
}

// CreateTemplate 实现 projects 域的模板钩子（4.3 接线）。
func CreateTemplate(files *FilesService) func(ctx context.Context, projectID, userID uuid.UUID, scenario string) error {
	return func(ctx context.Context, projectID, userID uuid.UUID, scenario string) error {
		_, err := files.CreateFile(ctx, projectID, "main.tex", TemplateForScenario(scenario), userID)
		return err
	}
}
