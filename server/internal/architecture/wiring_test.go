package architecture

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/bootstrap"
	"github.com/0verL1nk/GraduateProject/server/internal/config"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// TestBuildWiresCoreProviders 防复发 HELE-25：bootstrap.Build 漏注入不会 panic，
// 只会让功能静默降级（规范 Provider 缺失时检查报告被失败关闭逻辑拒绝）。
// 这里跑真实 Build（空 AGENT/EMBED/模型目录 + sqlite），断言 App 契约、关键域路由
// 与各域只读端点真实可用——nil Service 会在 handler 里 panic → 500。
//
// 说明：非导出字段无法跨包断言，故按架构守门人评审意见走「路由表 + 行为断言」
// 路线，不给 App 增加仅测试使用的字段。
func TestBuildWiresCoreProviders(t *testing.T) {
	app, cfg := buildWiringApp(t)

	routes := make(map[string]bool, len(app.API.Routes()))
	for _, route := range app.API.Routes() {
		routes[route.Method+" "+route.Path] = true
	}
	for _, want := range []string{
		"POST /api/v1/auth/register",
		"GET /api/v1/projects/",
		"GET /api/v1/projects/:project_id/documents",
		"GET /api/v1/projects/:project_id/latex-files",
		"POST /api/v1/projects/:project_id/agent/conversations",
		"GET /api/v1/norms/packs",
		"GET /api/v1/projects/:project_id/review-runs",
		"GET /api/v1/projects/:project_id/recheck-marks",
		"GET /api/v1/settings",
	} {
		assert.Truef(t, routes[want], "关键路由未注册：%s（域 Mount 漏挂）", want)
	}

	// 真实请求：DB + 鉴权中间件 + 各域 Service 全链路。只走只读、不触 S3 的端点。
	uid := uuid.Must(uuid.NewV7())
	require.NoError(t, app.DB.Create(&store.User{
		Username:     "architecture-wiring",
		PasswordHash: "x",
		BaseModel:    store.BaseModel{ID: store.UUID{UUID: uid}},
	}).Error)
	pid := store.MustNewUUID()
	require.NoError(t, app.DB.Create(&store.Project{
		BaseModel: store.BaseModel{ID: pid},
		Name:      "wiring",
		OwnerID:   store.UUID{UUID: uid},
	}).Error)
	token, err := auth.CreateAccessToken(cfg.SecretKey, uid.String(), cfg.AccessTokenExpireMinutes)
	require.NoError(t, err)

	server := httptest.NewServer(app.API)
	t.Cleanup(server.Close)

	project := "/api/v1/projects/" + pid.String()
	for _, path := range []string{
		"/api/v1/projects/",
		"/api/v1/settings",
		"/api/v1/norms/packs",
		project + "/norms",
		project + "/documents",
		project + "/latex-files",
		project + "/agent/conversations",
		project + "/review-runs",
		project + "/recheck-marks",
	} {
		status, code := getJSONEnvelope(t, server.URL+path, token)
		assert.Equalf(t, http.StatusOK, status, "GET %s 状态码", path)
		assert.Equalf(t, http.StatusOK, code, "GET %s 业务信封", path)
	}
}

// buildWiringApp 跑一次真实 Build（空 AGENT/EMBED/模型目录 + sqlite），注册收尾，
// 并把所用配置一并返回（调用方需要 SecretKey 等派生测试数据）。
func buildWiringApp(t *testing.T) (*bootstrap.App, *config.Settings) {
	t.Helper()
	cfg := wiringTestConfig(t)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	app, err := bootstrap.Build(ctx, cfg)
	require.NoError(t, err)
	require.NotNil(t, app.API)
	require.NotNil(t, app.DB)
	require.NotNil(t, app.Close)
	// LIFO：先关 DB 再让 agent 收尾会破坏终态落库，所以 DB 关闭要最后注册。
	if sqlDB, dbErr := app.DB.DB(); dbErr == nil {
		t.Cleanup(func() { _ = sqlDB.Close() })
	}
	t.Cleanup(func() { require.NoError(t, app.Close(context.Background())) })
	return app, cfg
}

// wiringTestConfig 取生产默认配置，再显式清空模型/嵌入/模型目录与外部存储：
// 这些能力缺失时装配仍必须成功（不配置不等于装配期崩溃）。
func wiringTestConfig(t *testing.T) *config.Settings {
	t.Helper()
	cfg, err := config.Load()
	require.NoError(t, err)
	cfg.DatabaseURL = "sqlite:///" + filepath.Join(t.TempDir(), "wiring.db")
	cfg.AgentAPIKey, cfg.AgentBaseURL, cfg.AgentModel = "", "", ""
	cfg.EmbedAPIKey, cfg.EmbedBaseURL, cfg.EmbedModel = "", "", ""
	cfg.ModelRegistryURL = ""
	cfg.NeonDatabaseURL = ""
	cfg.S3Endpoint, cfg.S3AccessKey, cfg.S3SecretKey, cfg.S3Bucket = "", "", "", ""
	// ValidateCacheDir 禁止缓存目录位于系统临时目录（防清理误删），用用户缓存区固定名：
	// Build 会启动资源预热 goroutine，测试进程无法安全回收它，固定目录避免反复运行堆积。
	cacheBase, err := os.UserCacheDir()
	require.NoError(t, err)
	cacheDir := filepath.Join(cacheBase, "papersage-architecture-wiring")
	require.NoError(t, os.MkdirAll(cacheDir, 0o700))
	cfg.LatexResourceCacheDir = cacheDir
	cfg.LatexResourceCacheMaxBytes = 1 << 20
	return cfg
}

func getJSONEnvelope(t *testing.T, url, token string) (status, code int) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, url, nil)
	require.NoError(t, err)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer func() { _ = resp.Body.Close() }()
	var envelope httpapi.Envelope
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&envelope))
	return resp.StatusCode, envelope.Code
}
