// Package bootstrap 组装应用：一条 Build 函数完成「配置→存储→域服务→
// HTTP 引擎」的全部装配。cmd/papersage 只保留进程生命周期（信号/优雅
// 停机），组件装配全部收进这里——main.go 不再 import 一堆域包。
package bootstrap

import (
	"context"
	"fmt"
	"log/slog"
	"net/smtp"
	"strings"
	"time"

	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/agent"
	"github.com/0verL1nk/GraduateProject/server/internal/agent/modelregistry"
	"github.com/0verL1nk/GraduateProject/server/internal/aiusage"
	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/citations"
	"github.com/0verL1nk/GraduateProject/server/internal/compilediag"
	"github.com/0verL1nk/GraduateProject/server/internal/config"
	"github.com/0verL1nk/GraduateProject/server/internal/documents"
	"github.com/0verL1nk/GraduateProject/server/internal/email"
	"github.com/0verL1nk/GraduateProject/server/internal/extract"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/latex"
	latexprofile "github.com/0verL1nk/GraduateProject/server/internal/latex/profile"
	"github.com/0verL1nk/GraduateProject/server/internal/norms"
	"github.com/0verL1nk/GraduateProject/server/internal/projects"
	"github.com/0verL1nk/GraduateProject/server/internal/rag"
	"github.com/0verL1nk/GraduateProject/server/internal/recheck"
	"github.com/0verL1nk/GraduateProject/server/internal/references"
	"github.com/0verL1nk/GraduateProject/server/internal/research"
	"github.com/0verL1nk/GraduateProject/server/internal/review"
	"github.com/0verL1nk/GraduateProject/server/internal/scenario"
	"github.com/0verL1nk/GraduateProject/server/internal/settings"
	"github.com/0verL1nk/GraduateProject/server/internal/sources"
	"github.com/0verL1nk/GraduateProject/server/internal/storage"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
	"github.com/0verL1nk/GraduateProject/server/internal/store/query"
	"github.com/0verL1nk/GraduateProject/server/internal/syssettings"
	"github.com/0verL1nk/GraduateProject/server/internal/writingstate"
)

// App 装配产物。调用方只拿它需要的东西（Engine 起服务、Closer 收尾）。
type App struct {
	API *httpapi.API // 挂载完毕的 gin 引擎（含全部域路由）
	DB  *gorm.DB
	// Close drains AI work; the process closes DB only after HTTP and AI return.
	Close func(context.Context) error
}

// Build 按依赖序装配整个应用。
func Build(ctx context.Context, cfg *config.Settings) (*App, error) {
	// ── 存储 ──
	db, err := store.Open(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("database init: %w", err)
	}

	// 生成 DAO（gorm.io/gen）的全局入口；域代码可用 query.Q.Documents 等
	query.SetDefault(db)

	// SUPERUSER_EMAILS 启动同步：改完 env 重启即对既有账号幂等提权，
	// 已登录用户刷新页面立即生效（认证中间件每请求重读用户行）。
	promoted, err := auth.SyncSuperusers(ctx, db, cfg.SuperuserEmails)
	if err != nil {
		return nil, fmt.Errorf("superuser sync: %w", err)
	}
	if promoted > 0 {
		slog.Info("superuser: promoted existing accounts from SUPERUSER_EMAILS", "count", promoted)
	}

	// 模型能力目录：后台刷新，不阻塞启动；失败时保持“未知”，由用户覆盖。
	modelregistry.Default.Start(ctx, cfg.ModelRegistryURL, time.Duration(cfg.ModelRegistryRefreshHours)*time.Hour)

	s3, err := storage.NewS3(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("s3 init: %w", err)
	}

	// ── 邮件（启动默认；运行时可被管理后台 email 组覆盖）──
	mailer := defaultMailer(cfg)
	if degradedMailer(syssettings.GetEmail(db), cfg) {
		slog.Warn("email: Resend/SMTP not configured; account emails (verification, password reset) will not be delivered")
	}

	// ── 域服务 ──
	authSvc := auth.NewService(db, cfg, mailer)
	latexFiles, err := latex.NewFilesService(db, s3)
	if err != nil {
		return nil, fmt.Errorf("latex files init: %w", err)
	}
	// 版本历史留存参数（env 注入；默认 200 版 / 30 天 / 20 自动 / 100 手动）。
	latexFiles.Retention = latex.VersionRetention{
		MaxRevisions:    int64(cfg.LatexVersionMaxRevisions),
		RetentionDays:   cfg.LatexVersionRetentionDays,
		AutoSnapshotMax: int64(cfg.LatexVersionAutoSnapshotMax),
		ManualMax:       int64(cfg.LatexVersionManualMax),
		GCInterval:      time.Duration(cfg.LatexVersionGCIntervalHours) * time.Hour,
	}
	latexFiles.RequireExpectedRevision = cfg.LatexRequireExpectedRevision
	latexFiles.StartGCRunner(ctx)
	projSvc := projects.NewService(db, latex.CreateTemplate(latexFiles))

	docSvc := documents.NewService(db, s3)

	setSvc := settings.NewService(db, cfg)

	compileSvc, err := latex.NewService(latex.NewClsiClient(cfg.LatexCLSIBaseURL, cfg.LatexCLSITimeoutSeconds), cfg)
	if err != nil {
		return nil, fmt.Errorf("latex compile init: %w", err)
	}
	compileQueue := latex.NewQueue(db, latexFiles, compileSvc, cfg)
	// Legacy CLSI jobs remain in the database for possible later reactivation,
	// but must not resume while browser compilation is the only supported path.
	// compileQueue.RecoverOnStartup(ctx)

	// ── RAG（嵌入端点：管理后台 embed 组 → env；都未配置哈希兜底）──
	embedder := defaultEmbedder(syssettings.GetEmbed(db), cfg)
	retrievalMode := retrievalModeFor(embedder)
	if retrievalMode == httpapi.RetrievalKeyword {
		slog.Warn("embedding: no admin embed config or EMBED_* env; semantic retrieval degraded to bag-of-words (hash) fallback")
	}
	ragStore, err := rag.NewStore(db, embedder, "")
	if err != nil {
		return nil, fmt.Errorf("rag store init: %w", err)
	}
	// Neon(pgvector)：配置了 NEON_DATABASE_URL 时启用，向量检索下推 PG
	if cfg.NeonDatabaseURL != "" {
		if err := ragStore.AttachNeon(ctx, cfg.NeonDatabaseURL); err != nil {
			// 拉不起不阻断启动：降级主库路径，日志提示
			slog.Warn("rag: neon attach failed, falling back to primary DB", "err", err)
		}
	}

	// 文献入库 → 索引钩子（documents 不 import rag：回调闭包解耦）
	docSvc.Indexer = &documents.DocIndexer{
		IndexDocument: indexDocumentHook(s3, ragStore),
		DeleteDocument: func(projectID, docID store.UUID) {
			if err := ragStore.DeleteSource(context.Background(), projectID, "document", docID); err != nil {
				slog.Warn("rag: delete doc index failed", "doc", docID.String(), "err", err)
			}
		},
	}
	// 永久删除项目后清理对象存储与派生索引（软删不触发级联，必须显式处理）。
	projSvc.OnPurge = purgeProjectHook(s3, ragStore)

	researchSvc := research.NewService(db)
	recheckSvc := recheck.NewService(db)
	sourcesSvc := sources.NewService(db, s3)
	// 引用解析（DOI/arXiv）只建一个实例：内部带缓存与按用户限流器，
	// 建两份会让限流形同虚设。
	citationSvc := citations.NewService(cfg)
	referencesSvc := references.NewService(db, latexFiles, sourcesSvc, citationSvc)
	// RAG 分块前缀由结构化文献字段确定性拼装（HELE-119 §2.4），不调用模型。
	ragStore.PrefixFor = referencesSvc.ContextPrefix

	// 学术规范资源库：内置种子随二进制分发，启动时幂等写入。
	// 种子校验不通过时启动失败——不允许无出处的规范进库。
	normSvc := norms.NewService(db)
	researchSvc.Norms = normSvc
	if err := norms.EnsureBuiltins(ctx, db); err != nil {
		return nil, fmt.Errorf("academic norms seed: %w", err)
	}
	// 来源版本发布后异步抽取；失败只记日志，不阻断上传。
	docSvc.OnSourceVersion = func(projectID, _ store.UUID, versionID store.UUID, _, _, _ string) {
		go func() {
			if err := sourcesSvc.ExtractVersion(context.Background(), projectID, versionID); err != nil {
				slog.Warn("sources: extract failed", "version", versionID.String(), "err", err)
			}
		}()
	}

	agentSvc := agent.NewService(db, s3, latexFiles, cfg, ragStore)
	agentSvc.Norms = normSvc
	// 模型调用计量：管理端健康看板与个人用量都读 ai_model_calls。
	aiUsageSvc := aiusage.NewService(db, cfg.AIUsageRetentionDays, cfg.AIUsageTimezone)
	agentSvc.Usage = aiUsageSvc

	// 检查域：确定性结构入口 + 范围化检查引擎（单元 Run 复用 agent 底座）。
	reviewSvc := review.NewService(db, latexFiles)
	reviewSvc.Agent = agentSvc
	reviewSvc.Research = researchSvc
	reviewSvc.Norms = normSvc
	reviewSvc.Cfg = cfg
	// agent 已先收敛遗留 agent_runs；这里把遗留检查任务一并置为失败。
	reviewSvc.ReconcileOrphaned(ctx)

	// ── HTTP ──
	engine := httpapi.New(nil)
	bundle, err := latexprofile.Embedded()
	if err != nil {
		return nil, fmt.Errorf("load embedded LaTeX resource profile: %w", err)
	}
	if err := latex.ValidateCacheDir(cfg.LatexResourceCacheDir); err != nil {
		return nil, err
	}
	resourceCache, err := latex.NewDiskCache(cfg.LatexResourceCacheDir, cfg.LatexResourceCacheMaxBytes)
	if err != nil {
		return nil, fmt.Errorf("latex resource cache init: %w", err)
	}
	if err := latex.MountResources(engine.Engine, bundle, resourceCache, cfg.LatexResourceMirrors); err != nil {
		return nil, fmt.Errorf("latex resource resolver init: %w", err)
	}
	engine.SetLatexResourceProfile(bundle.Profile.Profile)
	engine.SetRetrievalMode(retrievalMode)
	v1 := engine.Group(httpapi.APIVersion)
	adminMw := authSvc.ChainMiddleware(auth.AdminRequired())

	auth.Mount(v1, authSvc)
	scenario.Mount(v1)
	projects.Mount(v1, authSvc.AuthRequired(), projSvc)
	writingstate.Mount(v1, authSvc.AuthRequired(), writingstate.NewService(db))
	documents.Mount(v1, authSvc.AuthRequired(), docSvc)
	settings.Mount(v1, authSvc.AuthRequired(), setSvc)
	syssettings.Mount(v1, adminMw, syssettings.NewService(db))
	latex.MountFiles(v1, authSvc.AuthRequired(), latexFiles)
	latex.MountVersionSnapshots(v1, authSvc.AuthRequired(), latexFiles)
	latex.MountCompile(v1, authSvc.AuthRequired(), compileSvc, compileQueue)
	research.Mount(v1, authSvc.AuthRequired(), researchSvc)
	recheck.Mount(v1, authSvc.AuthRequired(), recheckSvc)
	sources.Mount(v1, authSvc.AuthRequired(), sourcesSvc)
	norms.Mount(v1, authSvc.AuthRequired(), normSvc)
	references.Mount(v1, authSvc.AuthRequired(), referencesSvc)
	compilediag.Mount(v1, authSvc, compilediag.NewService(db, cfg.CompileDiagnosticRetentionDays))
	aiusage.Mount(v1, authSvc, aiUsageSvc)
	agent.Mount(v1, authSvc.AuthRequired(), agentSvc)
	review.Mount(v1, authSvc.AuthRequired(), reviewSvc)
	citations.Mount(v1, authSvc.AuthRequired(), citationSvc)

	return &App{API: engine, DB: db, Close: agentSvc.Close}, nil
}

// defaultMailer 启动时的邮件 Provider（EMAIL_PROVIDER=resend/smtp/noop）。
func defaultMailer(cfg *config.Settings) email.Sender {
	switch cfg.EmailProvider {
	case "resend":
		// From 需要域名；缺域名的 key 发不出信，按未配置处理。
		if cfg.ResendAPIKey != "" && cfg.ResendDomain != "" {
			from := "PaperSage <noreply@" + cfg.ResendDomain + ">"
			return email.NewResend(cfg.ResendAPIKey, from, "https://api.resend.com")
		}
	case "smtp":
		// From/MAIL FROM 用 SMTP_USER；为空时多数中继会拒收。
		if cfg.SMTPHost != "" && cfg.SMTPUser != "" {
			a := smtp.PlainAuth("", cfg.SMTPUser, cfg.SMTPPassword, hostOnly(cfg.SMTPHost))
			return &email.SMTP{Host: cfg.SMTPHost, From: cfg.SMTPUser, Auth: a}
		}
	}
	return email.Noop{}
}

// defaultEmbedder 管理后台 embed 组优先，env 其次，哈希兜底。
func defaultEmbedder(admin syssettings.EmbedSettings, cfg *config.Settings) rag.Embedder {
	if admin.APIKey != "" && admin.BaseURL != "" {
		return &rag.HTTPEmbedder{BaseURL: admin.BaseURL, APIKey: admin.APIKey, Model: admin.Model}
	}
	if cfg.EmbedAPIKey != "" && cfg.EmbedBaseURL != "" {
		return &rag.HTTPEmbedder{BaseURL: cfg.EmbedBaseURL, APIKey: cfg.EmbedAPIKey, Model: cfg.EmbedModel}
	}
	return rag.HashEmbedder{}
}

// degradedMailer 按运行时解析顺序判断有效邮件器是否退化为 Noop：
// 管理后台 email 组优先（resend 需要 key+domain；noop 表示显式关闭），
// 否则看启动配置。
func degradedMailer(admin syssettings.EmailSettings, cfg *config.Settings) bool {
	switch admin.Provider {
	case "resend":
		if admin.ResendAPIKey != "" && admin.ResendDomain != "" {
			return false
		}
	case "noop":
		return true
	}
	_, isNoop := defaultMailer(cfg).(email.Noop)
	return isNoop
}

// embedderDegraded 报告嵌入器是否退回了哈希（词袋）实现。
func embedderDegraded(e rag.Embedder) bool {
	switch e.(type) {
	case rag.HashEmbedder, *rag.HashEmbedder:
		return true
	}
	return false
}

// retrievalModeFor 把嵌入器映射为 /health 公布的检索模式：界面据此如实告诉用户
// 资料检索是按语义匹配还是按关键词匹配。
func retrievalModeFor(e rag.Embedder) string {
	if embedderDegraded(e) {
		return httpapi.RetrievalKeyword
	}
	return httpapi.RetrievalSemantic
}

// indexDocumentHook 文献入库后的异步索引（抽取→索引，失败仅日志）。
func indexDocumentHook(s3 *storage.S3, ragStore *rag.Store) documents.IndexDocFn {
	return func(projectID, docID store.UUID, name, s3Key, contentType string) {
		ctx := context.Background()
		raw, err := s3.Get(ctx, s3Key)
		if err != nil {
			slog.Warn("rag: fetch doc failed", "key", s3Key, "err", err)
			return
		}
		text, err := extract.Text(ctx, raw, name, contentType, 0)
		if err != nil {
			slog.Warn("rag: extract failed", "name", name, "err", err)
			return
		}
		if _, err := ragStore.IndexSource(ctx, projectID, "document", docID, name, text); err != nil {
			slog.Warn("rag: index failed", "name", name, "err", err)
		}
	}
}

// purgeProjectHook 清理已永久删除项目的对象与派生索引。数据行已删，失败只记日志。
func purgeProjectHook(s3 storage.Storage, ragStore *rag.Store) func(context.Context, store.UUID, []string) {
	return func(ctx context.Context, projectID store.UUID, objectKeys []string) {
		for _, key := range objectKeys {
			if err := s3.Delete(ctx, key); err != nil {
				slog.Warn("purge: delete object failed", "key", key, "err", err)
			}
		}
		if err := ragStore.DeleteProject(ctx, projectID); err != nil {
			slog.Warn("purge: delete rag chunks failed", "project", projectID.String(), "err", err)
		}
	}
}

func hostOnly(hostport string) string {
	if i := strings.LastIndex(hostport, ":"); i > 0 {
		return hostport[:i]
	}
	return hostport
}
