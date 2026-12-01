//go:build integration

package projects_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/config"
	"github.com/0verL1nk/GraduateProject/server/internal/email"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/projects"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// 真实 PostgreSQL 外键下验证：含资料的项目彻底删除必须按 RESTRICT 依赖链清干净。
// SQLite 单测未开启 foreign_keys pragma，旧代码在单测里也能「删成功」，
// 只有真实外键才能证明级联顺序正确（HELE-95 的缺陷正是在这种盲区里逃逸的）。
func TestPurgeProjectPG(t *testing.T) {
	dsn := os.Getenv("TEST_PG_DSN")
	if dsn == "" {
		t.Skip("TEST_PG_DSN not set")
	}
	schema := fmt.Sprintf("projects_it_%d", time.Now().UnixNano())
	admin, err := gorm.Open(postgres.Open(dsn), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	require.NoError(t, admin.Exec("CREATE SCHEMA "+schema).Error)
	t.Cleanup(func() { _ = admin.Exec("DROP SCHEMA " + schema + " CASCADE").Error })

	sep := "?"
	if strings.Contains(dsn, "?") {
		sep = "&"
	}
	schemaDSN := dsn + sep + "search_path=" + schema
	require.NoError(t, store.MigrateUp(context.Background(), schemaDSN))

	db, err := gorm.Open(postgres.Open(schemaDSN), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	if sqlDB, err := db.DB(); err == nil {
		t.Cleanup(func() { _ = sqlDB.Close() })
	}

	cfg := &config.Settings{SecretKey: "test", AccessTokenExpireMinutes: 30, RefreshTokenExpireDays: 7}
	authSvc := auth.NewService(db, cfg, email.Noop{})
	svc := projects.NewService(db, nil)
	var purgedKeys []string
	svc.OnPurge = func(_ context.Context, _ store.UUID, keys []string) { purgedKeys = keys }

	api := httpapi.New(nil)
	projects.Mount(api.Group(httpapi.APIVersion), authSvc.AuthRequired(), svc)
	srv := httptest.NewServer(api)
	defer srv.Close()

	uid := uuid.New()
	require.NoError(t, db.Create(&store.User{
		BaseModel:    store.BaseModel{ID: store.UUID{UUID: uid}},
		Username:     "pg-tester",
		PasswordHash: "x",
	}).Error)
	token, err := auth.CreateAccessToken(cfg.SecretKey, uid.String(), 30)
	require.NoError(t, err)

	p, src := seedProjectSourceChain(t, db, store.UUID{UUID: uid}, "含资料项目")
	require.NoError(t, db.Delete(&p).Error)

	req, err := http.NewRequest(http.MethodDelete, srv.URL+"/api/v1/projects/trash/project/"+p.ID.String(), nil)
	require.NoError(t, err)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)

	var envelope map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&envelope))
	assert.Equal(t, float64(200), envelope["code"])

	assert.ElementsMatch(t, []string{
		"documents/original.pdf",
		"sources/original.pdf",
		"sources/original.pdf.txt",
		"latex/main.tex",
		"artifacts/report.txt",
	}, purgedKeys)

	assert.Zero(t, countRows[store.Document](t, db, "project_id = ?", p.ID))
	assert.Zero(t, countRows[store.LatexFile](t, db, "project_id = ?", p.ID))
	assert.Zero(t, countRows[store.ProjectSource](t, db, "project_id = ?", p.ID))
	assert.Zero(t, countRows[store.SourceVersion](t, db, "source_id = ?", src.ID))
	assert.Zero(t, countRows[store.SourceExtraction](t, db, "source_version_id IN (?)",
		db.Model(&store.SourceVersion{}).Select("id").Where("source_id = ?", src.ID)))
	assert.Zero(t, countRows[store.SourceSegment](t, db, "extraction_id IN (?)",
		db.Model(&store.SourceExtraction{}).Select("id").Where("source_version_id IN (?)",
			db.Model(&store.SourceVersion{}).Select("id").Where("source_id = ?", src.ID))))
	assert.Zero(t, countRows[store.AgentArtifact](t, db, "project_id = ?", p.ID), "projects 级联应清掉产物行")
	assert.Zero(t, countRows[store.Project](t, db, "id = ?", p.ID))
}
