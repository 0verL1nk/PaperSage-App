// Command seed 向 E2E 数据库写入确定性种子数据（Go 版 seed_e2e_user.py）。
// 幂等：已存在的行跳过。S3_ENDPOINT 未设置时跳过对象上传。
package main

import (
	"bytes"
	"context"
	"crypto/md5"
	cryptoSha256 "crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/config"
	"github.com/0verL1nk/GraduateProject/server/internal/norms"
	"github.com/0verL1nk/GraduateProject/server/internal/storage"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

var (
	e2eUserID    = uuid.MustParse("11111111-1111-1111-1111-111111111111")
	e2eProjectID = uuid.MustParse("22222222-2222-2222-2222-222222222222")
	e2eGroupID   = uuid.MustParse("33333333-3333-3333-3333-333333333333")

	// 跨章节检查固定案例（本科毕设 / 学术小论文各一套）。
	e2eReviewProjectID     = uuid.MustParse("44444444-4444-4444-4444-444444444444")
	e2eReviewDocumentID    = uuid.MustParse("55555555-5555-5555-5555-555555555555")
	e2eIntroPaperProjectID = uuid.MustParse("66666666-6666-6666-6666-666666666666")

	e2eUsername = "e2euser"
	e2ePassword = "e2epass1" // 前端 zod 口令规则：≥8 位含字母数字
)

type seedFile struct{ path, ctype, content string }

func fileSeed() []seedFile {
	return []seedFile{
		{"main.tex", "text/x-tex", "\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n"},
		{"refs.bib", "text/x-bibtex", "@misc{test, title={Test}, year={2025}}\n"},
		{"sections/intro.tex", "text/x-tex", "\\section{Introduction}\nIntro text.\n"},
	}
}

// reviewFileSeed 是本科毕设固定案例，按场景骨架生成 10 个文件。
// 刻意植入：设计声明三种角色、实现只做两种、测试只覆盖写作检查、结论仍称全部完成；
// 测试章写 120 份样本、结论写 200 份；绪论与结论重复同一句话；准确率没有原始记录。
func reviewFileSeed() []seedFile {
	return []seedFile{
		{"main.tex", "text/x-tex", `% !TEX program = xelatex
\documentclass[UTF8,a4paper,12pt]{ctexart}
\usepackage{geometry}
\geometry{margin=2.5cm}
\title{基于大模型的本科毕业论文写作辅助方法}
\author{示例作者}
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
`},
		{"front/abstract.tex", "text/x-tex", `\begin{abstract}
本科毕业论文写作中常见章节目标与结论不一致、论断缺少证据、章节之间表述重复等问题。
本文提出一种面向章节的写作辅助方法，结合项目背景、章节计划与资料证据给出有据可查的建议。
在固定测试集上，写作建议的采纳率提升 8\%。
\end{abstract}

\noindent\textbf{关键词：}写作辅助；跨章节检查；学术规范
`},
		{"sections/01-introduction.tex", "text/x-tex", `\section{绪论}
\subsection{研究背景与意义}
本科毕业论文写作中，章节目标与结论不一致、论断缺少证据的问题普遍存在。
本文提出了一种面向本科毕业论文的写作辅助方法。
\subsection{国内外研究现状}
现有写作工具多聚焦于语法与格式，对论证是否闭环关注不足。\cite{example2026}
\subsection{研究内容与论文结构}
本文的目标是让写作建议有据可查，并给出可定位的修改方向。
`},
		{"sections/02-related-work.tex", "text/x-tex", `\section{相关技术与理论基础}
大语言模型为语义层面的写作分析提供了基础。
检索增强生成把项目资料与原文证据带入上下文，降低无据断言的风险。
学术规范库负责提供可追溯的规范条目，供写作建议引用。
`},
		{"sections/03-design.tex", "text/x-tex", `\section{系统需求与总体设计}
\subsection{需求分析}
系统支持管理员、教师、学生三种用户角色。
写作检查模块负责定位章节目标与结论不一致的问题。
\subsection{总体架构}
系统由材料组织、章节计划、写作建议与跨章节检查四部分组成。
`},
		{"sections/04-implementation.tex", "text/x-tex", `\section{系统实现}
\subsection{关键模块实现}
系统实现了管理员与学生两种用户角色，教师角色的权限模型尚未落地。
使用者可以在写作页看到逐条建议，并定位到对应的章节与段落。
写作检查模块按章节单元调用模型完成审阅，并把结论写回检查报告。
`},
		{"sections/05-evaluation.tex", "text/x-tex", `\section{系统测试与结果分析}
\subsection{测试环境与用例}
测试只覆盖写作检查主流程，未测试教师角色与性能。
本研究共收集 120 份有效样本。
\subsection{结果分析}
在固定测试集上的准确率达到 92\%。
`},
		{"sections/06-conclusion.tex", "text/x-tex", `\section{结论与展望}
本文提出了一种面向本科毕业论文的写作辅助方法。
本研究共收集 200 份有效样本。
三个目标均已实现并通过测试，表明该方法能够提升写作效率。
后续将补充教师角色的权限模型与性能测试。\cite{missing2024}
`},
		{"back/references.bib", "text/x-bibtex", `@misc{example2026,
  author = {示例作者},
  title  = {示例文献，请替换为真实文献},
  year   = {2026}
}
`},
		{"back/acknowledgements.tex", "text/x-tex", `\section*{致谢}
感谢在写作过程中提供帮助的同学与朋友。请在此撰写致谢内容，完成后删除本提示。
`},
	}
}

// introPaperFileSeed 是学术小论文固定案例：引言声称三项贡献，方法只覆盖两项，
// 结果只与一个基线比较，结论仍写「全面优于现有方法」，用于演示贡献—结果不闭环。
func introPaperFileSeed() []seedFile {
	return []seedFile{
		{"main.tex", "text/x-tex", `% !TEX program = xelatex
\documentclass[UTF8,a4paper,12pt]{ctexart}
\title{面向本科毕业论文的写作辅助方法}
\author{示例作者}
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
`},
		{"front/abstract.tex", "text/x-tex", `\begin{abstract}
本文提出面向本科毕业论文的写作辅助方法，并在跨章节检查中结合项目材料给出有据建议。
实验显示写作建议采纳率提升 15\%。
\end{abstract}

\noindent\textbf{关键词：}写作辅助；跨章节检查；学术规范
`},
		{"sections/01-introduction.tex", "text/x-tex", `\section{引言}
本科毕业论文写作中，章节目标与结论不一致、论断缺少证据的问题普遍存在。
本文有三项贡献：第一，提出面向章节的写作建议方法；第二，构建跨章节检查流程；第三，在公开数据上全面优于现有方法。
`},
		{"sections/02-method.tex", "text/x-tex", `\section{方法}
本文按「材料—计划—建议」组织写作建议，对应第一项贡献。
跨章节检查复用项目已采用的学术规范，对应第二项贡献。
`},
		{"sections/03-results-discussion.tex", "text/x-tex", `\section{结果与讨论}
我们在 1 个基线系统上做了比较，写作建议采纳率提升 8\%。
样本规模较小，尚未做显著性检验。
`},
		{"sections/04-conclusion.tex", "text/x-tex", `\section{结论}
本文的方法在实验中提升 15\%，全面优于现有方法。\cite{missing2024}
后续将扩大样本规模。请在此撰写「局限」的内容，完成后删除本提示。
`},
		{"back/references.bib", "text/x-bibtex", `@misc{example2026,
  author = {示例作者},
  title  = {示例文献，请替换为真实文献},
  year   = {2026}
}
`},
	}
}

const reviewDocumentText = "样本说明：本研究共收集 120 份有效样本，覆盖 3 所高校的本科生。本文提出了一种面向本科毕业论文的写作辅助方法。\n"

func reviewDocumentKey() string {
	return "projects/" + e2eReviewProjectID.String() + "/documents/sample-notes.txt"
}

func main() {
	if err := run(); err != nil {
		log.Fatalf("seed: %v", err)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	db, err := store.Open(context.Background(), cfg)
	if err != nil {
		return err
	}
	ctx := context.Background()

	// 内置规范包只在服务启动时写入；独立执行 make seed 的库也要能按 pack key 找到规范。
	if err := norms.EnsureBuiltins(ctx, db); err != nil {
		return err
	}

	// ── user（bcrypt(SHA-256(password))，与 Python hash_password 相同）──
	var user store.User
	if err := db.Where("username = ?", e2eUsername).First(&user).Error; err != nil {
		// 前端双哈希协议：SHA-256(plain) 再 bcrypt（保留，这是契约不是怪癖）
		sha := sha256sum(e2ePassword)
		hashed, err := auth.HashPassword(sha)
		if err != nil {
			return err
		}
		email := "e2e@papersage.test"
		user = store.User{
			BaseModel:    store.BaseModel{ID: store.UUID{UUID: e2eUserID}},
			Username:     e2eUsername,
			PasswordHash: hashed,
			Email:        &email,
			IsActive:     true,
		}
		if err := db.Create(&user).Error; err != nil {
			return err
		}
		fmt.Printf("✓ Created user id=%s username=%s\n", e2eUserID, e2eUsername)
	} else {
		fmt.Printf("= User %s already exists, skipping\n", e2eUsername)
	}

	// ── group ──
	var group store.ProjectGroup
	if err := db.Where("id = ?", store.UUID{UUID: e2eGroupID}).First(&group).Error; err != nil {
		group = store.ProjectGroup{
			BaseModel: store.BaseModel{ID: store.UUID{UUID: e2eGroupID}},
			Name:      "e2e-default-group", OwnerID: store.UUID{UUID: e2eUserID}, SortOrder: 0,
		}
		if err := db.Create(&group).Error; err != nil {
			return err
		}
		fmt.Printf("✓ Created group id=%s\n", e2eGroupID)
	} else {
		fmt.Printf("= Group %s already exists, skipping\n", e2eGroupID)
	}

	// ── project ──
	var project store.Project
	if err := db.Where("id = ?", store.UUID{UUID: e2eProjectID}).First(&project).Error; err != nil {
		desc := "E2E seed project"
		project = store.Project{
			BaseModel: store.BaseModel{ID: store.UUID{UUID: e2eProjectID}},
			Name:      "default-project", Description: &desc,
			OwnerID: store.UUID{UUID: e2eUserID}, GroupID: &store.UUID{UUID: e2eGroupID},
			Status: "active",
		}
		if err := db.Create(&project).Error; err != nil {
			return err
		}
		fmt.Printf("✓ Created project id=%s\n", e2eProjectID)
	} else {
		fmt.Printf("= Project %s already exists, skipping\n", e2eProjectID)
	}

	// ── latex files（content_hash 统一 md5，与服务层去重逻辑一致；
	//     修正 Python seed 用 sha256 而服务用 md5 的不一致坏设计）──
	if err := seedLatexFiles(db, store.UUID{UUID: e2eProjectID}, fileSeed()); err != nil {
		return err
	}

	if err := seedReviewCase(ctx, db, user); err != nil {
		return err
	}
	if err := seedIntroPaperCase(ctx, db, user); err != nil {
		return err
	}

	// ── S3 对象（可选）──
	if cfg.S3Endpoint != "" {
		if err := seedS3(ctx, cfg); err != nil {
			fmt.Printf("! S3 seed skipped: %v\n", err)
		}
	} else {
		fmt.Println("! S3_ENDPOINT not set, skipping S3 seed")
	}

	// ── 导出 GITHUB_ENV（CI）──
	if ge := os.Getenv("GITHUB_ENV"); ge != "" {
		f, err := os.OpenFile(ge, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
		if err == nil {
			_, _ = fmt.Fprintf(f,
				"E2E_USER=%s\nE2E_PASS=%s\nE2E_PROJECT_ID=%s\nE2E_REVIEW_PROJECT_ID=%s\nE2E_INTRO_PAPER_PROJECT_ID=%s\n",
				e2eUsername, e2ePassword, e2eProjectID, e2eReviewProjectID, e2eIntroPaperProjectID)
			_ = f.Close()
		}
	}
	fmt.Printf("✓ seed complete (user=%s project=%s)\n", e2eUsername, e2eProjectID)
	return nil
}

// seedLatexFiles 按内容哈希幂等写入：新文件创建，内容变化更新，内容相同跳过。
// 只判断「是否存在」会让旧库永远停留在旧骨架，固定案例必须能随代码升级。
func seedLatexFiles(db *gorm.DB, projectID store.UUID, seed []seedFile) error {
	var files []store.LatexFile
	_ = db.Where("project_id = ?", projectID).Find(&files).Error
	existing := map[string]store.LatexFile{}
	for _, f := range files {
		existing[f.FilePath] = f
	}
	for _, sf := range seed {
		sum := md5.Sum([]byte(sf.content))
		hash := hex.EncodeToString(sum[:])
		key := storage.BuildKey(projectID.String(), sf.path)
		ctype, sz, k := sf.ctype, int64(len(sf.content)), key
		current, ok := existing[sf.path]
		if ok && current.ContentHash != nil && *current.ContentHash == hash {
			fmt.Printf("= File %s unchanged, skipping\n", sf.path)
			continue
		}
		if ok {
			if err := db.Model(&store.LatexFile{}).Where("id = ?", current.ID).Updates(map[string]any{
				"content_type": ctype, "size_bytes": sz, "content_hash": hash,
				"s3_key": k, "last_saved_at": utcNow(),
			}).Error; err != nil {
				return err
			}
			fmt.Printf("✓ Updated latex file %s\n", sf.path)
			continue
		}
		f := store.LatexFile{
			ProjectID:   projectID,
			FilePath:    sf.path,
			ContentType: &ctype,
			SizeBytes:   sz,
			ContentHash: &hash,
			S3Key:       &k,
			LastSavedAt: utcNow(),
		}
		if err := db.Create(&f).Error; err != nil {
			return err
		}
		fmt.Printf("✓ Created latex file %s\n", sf.path)
	}
	return nil
}

// seedReviewCase 幂等写入跨章节检查固定案例：项目、4 章正文、可读资料、
// 研究蓝图与一份已采用章节计划。演示脚本依赖这些固定内容产生三类问题。
func seedReviewCase(ctx context.Context, db *gorm.DB, user store.User) error {
	_ = ctx
	projectID := store.UUID{UUID: e2eReviewProjectID}
	var project store.Project
	if err := db.Where("id = ?", projectID).First(&project).Error; err != nil {
		desc := "固定演示案例：方法写 120 份样本、结论写 200 份，引言与结果重复同一句话，结果章论断缺证据。"
		project = store.Project{
			BaseModel:   store.BaseModel{ID: projectID},
			Name:        "跨章节检查固定案例（本科毕设）",
			Description: &desc,
			OwnerID:     user.ID, GroupID: &store.UUID{UUID: e2eGroupID},
			Status: "active", Scenario: "undergraduate_thesis",
		}
		if err := db.Create(&project).Error; err != nil {
			return err
		}
		fmt.Printf("✓ Created review project id=%s\n", e2eReviewProjectID)
	} else {
		fmt.Printf("= Review project %s already exists, skipping\n", e2eReviewProjectID)
	}
	if err := seedLatexFiles(db, projectID, reviewFileSeed()); err != nil {
		return err
	}
	// 清掉旧单文件骨架留下的章节文件，否则固定案例会同时挂着两套路径。
	legacyPaths := []string{
		"chapters/intro.tex", "chapters/method.tex", "chapters/design.tex",
		"chapters/implementation.tex", "chapters/evaluation.tex",
		"chapters/results.tex", "chapters/conclusion.tex",
	}
	if err := db.Where("project_id = ? AND file_path IN ?", projectID, legacyPaths).
		Delete(&store.LatexFile{}).Error; err != nil {
		return err
	}

	var doc store.Document
	if err := db.Where("project_id = ? AND name = ?", projectID, "sample-notes.txt").First(&doc).Error; err != nil {
		doc = store.Document{
			BaseModel: store.BaseModel{ID: store.UUID{UUID: e2eReviewDocumentID}},
			Name:      "sample-notes.txt", Type: "text/plain",
			Size: int64(len(reviewDocumentText)), Status: "uploaded",
			S3Key: reviewDocumentKey(), ProjectID: projectID, OwnerID: user.ID,
		}
		if err := db.Create(&doc).Error; err != nil {
			return err
		}
		fmt.Println("✓ Created review sample document")
	}

	var state store.ProjectWritingState
	if err := db.Where("project_id = ?", projectID).First(&state).Error; err != nil {
		brief, _ := json.Marshal(map[string]any{
			"topic":            "基于大模型的本科毕业论文写作辅助方法",
			"background":       "本科毕业论文写作中常见章节目标与结论不一致、论断缺少证据、章节重复等问题。",
			"questions":        []string{"如何在不编造文献的前提下给出有据可查的写作建议？"},
			"goals":            []string{"实现跨章节检查，定位目标—结论不一致与证据缺口"},
			"scope_out":        []string{"不做查重与 AI 检测"},
			"objects_and_data": "4 章正文与 1 份样本说明资料",
			"methods":          "真实模型结合项目背景、章节计划与资料证据进行语义审阅",
			"key_chapters":     []string{"引言", "研究方法", "实验结果", "结论", "讨论"},
			"milestones":       []string{},
			"constraints":      []string{"引用遵循 GB/T 7714"},
			"known_facts":      []string{"样本说明资料记录了 120 份有效样本"},
			"assumptions":      []string{},
			"unverified":       []string{"准确率 92% 尚无原始实验记录"},
		})
		requirements, _ := json.Marshal([]map[string]string{
			{"id": "r1", "text": "参考文献按 GB/T 7714 格式著录", "source": "学校写作指南", "note": ""},
		})
		phases, _ := json.Marshal(map[string]string{"prepare": "done", "write": "in_progress", "review": "in_progress"})
		state = store.ProjectWritingState{
			ProjectID: projectID, Brief: datatypes.JSON(brief), Requirements: datatypes.JSON(requirements),
			Phases: datatypes.JSON(phases), CurrentPhase: "review", Revision: 1,
		}
		if err := db.Create(&state).Error; err != nil {
			return err
		}
		fmt.Println("✓ Created review writing state")
	}

	if err := seedChapterPlan(db, projectID, user.ID, reviewPlanPayload(doc.ID.UUID)); err != nil {
		return err
	}
	return seedNorms(ctx, db, user.ID, projectID, "cn-undergrad-thesis-general-2026",
		[]string{"GBT7713-STRUCTURE", "GBT7713-ABSTRACT", "GBT7714-CORRESPONDENCE"})
}

// seedIntroPaperCase 幂等写入学术小论文固定案例：7 个文件、已采用的 6 节计划与写作状态。
func seedIntroPaperCase(ctx context.Context, db *gorm.DB, user store.User) error {
	_ = ctx
	projectID := store.UUID{UUID: e2eIntroPaperProjectID}
	var project store.Project
	if err := db.Where("id = ?", projectID).First(&project).Error; err != nil {
		desc := "固定演示案例：引言声称三项贡献，方法只覆盖两项；摘要写提升 15%、结果写 8%；结论引用不存在的文献。"
		project = store.Project{
			BaseModel:   store.BaseModel{ID: projectID},
			Name:        "跨章节检查固定案例（学术小论文）",
			Description: &desc,
			OwnerID:     user.ID, GroupID: &store.UUID{UUID: e2eGroupID},
			Status: "active", Scenario: store.ScenarioIntroPaper,
		}
		if err := db.Create(&project).Error; err != nil {
			return err
		}
		fmt.Printf("✓ Created intro paper project id=%s\n", e2eIntroPaperProjectID)
	} else {
		fmt.Printf("= Intro paper project %s already exists, skipping\n", e2eIntroPaperProjectID)
	}
	if err := seedLatexFiles(db, projectID, introPaperFileSeed()); err != nil {
		return err
	}

	var state store.ProjectWritingState
	if err := db.Where("project_id = ?", projectID).First(&state).Error; err != nil {
		brief, _ := json.Marshal(map[string]any{
			"topic":            "面向本科毕业论文的写作辅助方法",
			"background":       "章节目标与结论不一致、论断缺少证据的问题普遍存在。",
			"questions":        []string{"如何让写作建议有据可查？"},
			"goals":            []string{"验证贡献—方法—结果—结论的一致性检查"},
			"scope_out":        []string{"不做查重与 AI 检测"},
			"objects_and_data": "7 个文件与 1 个基线系统",
			"methods":          "真实模型结合章节计划与原文证据进行语义审阅",
			"key_chapters":     []string{"引言", "方法", "结果与讨论", "结论"},
			"milestones":       []string{},
			"constraints":      []string{"引用遵循 GB/T 7714"},
			"known_facts":      []string{"结果只与 1 个基线比较，提升 8%"},
			"assumptions":      []string{},
			"unverified":       []string{"摘要与结论声称提升 15% 尚无实验记录"},
		})
		requirements, _ := json.Marshal([]map[string]string{
			{"id": "r1", "text": "参考文献按 GB/T 7714 格式著录", "source": "期刊投稿要求", "note": ""},
		})
		phases, _ := json.Marshal(map[string]string{"prepare": "done", "write": "done", "review": "in_progress"})
		state = store.ProjectWritingState{
			ProjectID: projectID, Brief: datatypes.JSON(brief), Requirements: datatypes.JSON(requirements),
			Phases: datatypes.JSON(phases), CurrentPhase: "review", Revision: 1,
		}
		if err := db.Create(&state).Error; err != nil {
			return err
		}
		fmt.Println("✓ Created intro paper writing state")
	}

	if err := seedChapterPlan(db, projectID, user.ID, introPaperPlanPayload()); err != nil {
		return err
	}
	return seedNorms(ctx, db, user.ID, projectID, "cn-intro-paper-general-2026",
		[]string{"GBT7713-2-STRUCTURE", "GBT7713-2-ABSTRACT", "CONCLUSION-NO-NEW-EVIDENCE"})
}

// seedChapterPlan 幂等写入已采用的章节计划：内容不变跳过，内容变化追加新修订并设为已采用。
// 修订不可变（store/research_artifact.go），所以升级只能追加，不能原地改旧行。
func seedChapterPlan(db *gorm.DB, projectID, userID store.UUID, payload []byte) error {
	var artifact store.ResearchArtifact
	err := db.Where("project_id = ? AND kind = ?", projectID, store.ResearchArtifactChapterPlan).
		Order("updated_at DESC").First(&artifact).Error
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		err = db.Transaction(func(tx *gorm.DB) error {
			artifact = store.ResearchArtifact{
				ProjectID: projectID, Kind: store.ResearchArtifactChapterPlan, State: "active",
				CurrentRevision: 1, CreatedBy: userID,
			}
			if err := tx.Create(&artifact).Error; err != nil {
				return err
			}
			rev := store.ResearchArtifactRevision{
				ArtifactID: artifact.ID, Revision: 1, PayloadJSON: datatypes.JSON(payload),
				Origin: "user", Status: store.ResearchArtifactRevisionAdopted, CreatedBy: userID,
			}
			if err := tx.Create(&rev).Error; err != nil {
				return err
			}
			return tx.Model(&store.ResearchArtifact{}).Where("id = ?", artifact.ID).
				Updates(map[string]any{"current_revision": 1, "adopted_revision": 1}).Error
		})
		if err != nil {
			return err
		}
		fmt.Printf("✓ Created and adopted chapter plan for %s\n", projectID)
		return nil
	case err != nil:
		return err
	}

	revision := artifact.CurrentRevision
	if artifact.AdoptedRevision != nil {
		revision = *artifact.AdoptedRevision
	}
	var current store.ResearchArtifactRevision
	err = db.Where("artifact_id = ? AND revision = ?", artifact.ID, revision).First(&current).Error
	switch {
	case err == nil && bytes.Equal(current.PayloadJSON, payload):
		fmt.Printf("= Chapter plan for %s unchanged, skipping\n", projectID)
		return nil
	case err != nil && !errors.Is(err, gorm.ErrRecordNotFound):
		return err
	}

	next := artifact.CurrentRevision + 1
	err = db.Transaction(func(tx *gorm.DB) error {
		rev := store.ResearchArtifactRevision{
			ArtifactID: artifact.ID, Revision: next, PayloadJSON: datatypes.JSON(payload),
			Origin: "user", Status: store.ResearchArtifactRevisionAdopted, CreatedBy: userID,
		}
		if err := tx.Create(&rev).Error; err != nil {
			return err
		}
		return tx.Model(&store.ResearchArtifact{}).Where("id = ?", artifact.ID).
			Updates(map[string]any{"current_revision": next, "adopted_revision": next}).Error
	})
	if err != nil {
		return err
	}
	fmt.Printf("✓ Updated chapter plan for %s to revision %d\n", projectID, next)
	return nil
}

// seedNorms 按「规范包 key + 条目 code」采用内置规范；已采用的条目由 Adopt 幂等跳过。
func seedNorms(ctx context.Context, db *gorm.DB, userID, projectID store.UUID, packKey string, codes []string) error {
	adopted, err := norms.NewService(db).AdoptByCode(ctx, userID, projectID, packKey, codes)
	if err != nil {
		return err
	}
	if !adopted {
		fmt.Printf("= Norms from %s already adopted for %s, skipping\n", packKey, projectID)
		return nil
	}
	fmt.Printf("✓ Adopted %d norms from %s for %s\n", len(codes), packKey, projectID)
	return nil
}

// introPaperPlanPayload 与 intro_paper 场景骨架一致：摘要 + 4 章（文献库不是稿件章节）。
func introPaperPlanPayload() []byte {
	sections := []map[string]any{
		{"id": "abstract", "title": "摘要与关键词", "responsibility": "目的、方法、主要结果与结论", "order": 1, "filePath": "front/abstract.tex"},
		{"id": "introduction", "title": "1 引言", "responsibility": "研究背景、问题缺口与本文贡献", "order": 2, "filePath": "sections/01-introduction.tex"},
		{"id": "method", "title": "2 方法", "responsibility": "方法、模型或系统设计", "order": 3, "filePath": "sections/02-method.tex", "dependencies": []string{"introduction"}},
		{"id": "results_discussion", "title": "3 结果与讨论", "responsibility": "实验设置、结果、分析与局限", "order": 4, "filePath": "sections/03-results-discussion.tex", "dependencies": []string{"method"}},
		{"id": "conclusion", "title": "4 结论", "responsibility": "回答引言问题、总结发现与后续工作", "order": 5, "filePath": "sections/04-conclusion.tex", "dependencies": []string{"results_discussion"}},
	}
	payload, _ := json.Marshal(map[string]any{"sections": sections})
	return payload
}

// reviewPlanPayload 与 undergraduate 场景骨架一致：摘要 + 6 章 + 致谢（文献库不是稿件章节）。
func reviewPlanPayload(documentID uuid.UUID) []byte {
	payload, _ := json.Marshal(map[string]any{
		"sections": []map[string]any{
			{"id": "abstract", "title": "摘要与关键词", "responsibility": "研究目的、方法、主要结果与结论；关键词 3–5 个。", "order": 1, "filePath": "front/abstract.tex"},
			{
				"id": "introduction", "title": "第 1 章 绪论", "responsibility": "背景与意义、国内外研究现状、研究内容与论文结构。", "order": 2,
				"questions": []string{"研究问题是什么？"}, "filePath": "sections/01-introduction.tex",
				"claims": []map[string]any{{
					"text": "本文提出一种面向本科毕业论文的写作辅助方法", "status": "reported",
					"evidence": []map[string]any{{"documentId": documentID.String(), "quote": "本文提出了一种面向本科毕业论文的写作辅助方法。"}},
				}},
			},
			{"id": "related_work", "title": "第 2 章 相关技术与理论基础", "responsibility": "支撑本课题的理论、技术与工具。", "order": 3, "filePath": "sections/02-related-work.tex", "dependencies": []string{"introduction"}},
			{"id": "design", "title": "第 3 章 系统需求与总体设计", "responsibility": "需求分析、总体架构、模块与数据设计。", "order": 4, "filePath": "sections/03-design.tex", "dependencies": []string{"related_work"}},
			{"id": "implementation", "title": "第 4 章 系统实现", "responsibility": "关键模块实现与关键技术问题。", "order": 5, "filePath": "sections/04-implementation.tex", "dependencies": []string{"design"}},
			{
				"id": "evaluation", "title": "第 5 章 系统测试与结果分析", "responsibility": "测试环境、用例、结果与对比。", "order": 6,
				"questions": []string{"结果是否支持结论？"}, "filePath": "sections/05-evaluation.tex",
				"dependencies": []string{"implementation"},
				"claims": []map[string]any{{
					"text": "共收集 120 份有效样本", "status": "reported",
					"evidence": []map[string]any{{"documentId": documentID.String(), "quote": "本研究共收集 120 份有效样本。"}},
				}},
			},
			{
				"id": "conclusion", "title": "第 6 章 结论与展望", "responsibility": "回答研究问题、总结不足与后续工作。", "order": 7,
				"questions": []string{"结论是否与实现和测试一致？"}, "filePath": "sections/06-conclusion.tex",
				"dependencies": []string{"evaluation"},
				"claims":       []map[string]any{{"text": "三个目标均已实现并通过测试", "status": "not_read"}},
			},
			{"id": "acknowledgements", "title": "致谢", "responsibility": "致谢。", "order": 8, "filePath": "back/acknowledgements.tex"},
		},
	})
	return payload
}

func seedS3(ctx context.Context, cfg *config.Settings) error {
	s3, err := storage.NewS3(ctx, cfg)
	if err != nil {
		return err
	}
	// 等待 bucket 可达（最多 60s，对齐 _wait_for_s3；探种子对象 HEAD）
	probeKey := storage.BuildKey(e2eProjectID.String(), "main.tex")
	for i := 0; i < 30; i++ {
		if s3.Exists(ctx, probeKey) {
			break
		}
		time.Sleep(2 * time.Second)
	}
	for _, sf := range fileSeed() {
		uploadSeedObject(ctx, s3, e2eProjectID, sf)
	}
	for _, sf := range reviewFileSeed() {
		uploadSeedObject(ctx, s3, e2eReviewProjectID, sf)
	}
	for _, sf := range introPaperFileSeed() {
		uploadSeedObject(ctx, s3, e2eIntroPaperProjectID, sf)
	}
	docKey := reviewDocumentKey()
	if s3.Exists(ctx, docKey) {
		fmt.Printf("= S3 object %s already exists, skipping\n", docKey)
	} else if err := s3.Put(ctx, docKey, []byte(reviewDocumentText)); err != nil {
		fmt.Printf("! Failed to upload %s: %v\n", docKey, err)
	} else {
		fmt.Printf("✓ Uploaded S3 object %s\n", docKey)
	}
	return nil
}

// uploadSeedObject 按内容比对后写入：内容一致跳过，避免旧库上文件行升级了、对象还是旧的。
func uploadSeedObject(ctx context.Context, s3 storage.Storage, projectID uuid.UUID, sf seedFile) {
	key := storage.BuildKey(projectID.String(), sf.path)
	if current, err := s3.Get(ctx, key); err == nil && string(current) == sf.content {
		fmt.Printf("= S3 object %s unchanged, skipping\n", key)
		return
	}
	if err := s3.Put(ctx, key, []byte(sf.content)); err != nil {
		fmt.Printf("! Failed to upload %s: %v\n", key, err)
		return
	}
	fmt.Printf("✓ Uploaded S3 object %s\n", key)
}

func sha256sum(s string) string {
	h := cryptoSha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func utcNow() *time.Time {
	t := time.Now().UTC()
	return &t
}
