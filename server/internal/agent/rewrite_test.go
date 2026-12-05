package agent_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/0verL1nk/GraduateProject/server/internal/agent"
	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/config"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/latex"
	"github.com/0verL1nk/GraduateProject/server/internal/norms"
	"github.com/0verL1nk/GraduateProject/server/internal/rag"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
	"github.com/0verL1nk/GraduateProject/server/internal/testdb"
	"github.com/0verL1nk/GraduateProject/server/internal/testutil"
	"github.com/0verL1nk/GraduateProject/server/internal/testutil/ragfake"
	"gorm.io/datatypes"
)

const (
	rewriteSelection = `已有研究表明（\cite{zhang2024}），该方法在小样本下收敛较慢，因此本文采用分阶段训练策略来缓解这一问题。`
	rewritePlan      = `{"sections":[{"id":"s1","title":"研究方法","responsibility":"说明训练策略与实验设置","order":1,"filePath":"main.tex"}]}`
	rewriteNormRule  = "引用需标注具体来源，不得使用无法回溯的表述。"
)

type rewriteNorms struct{ entries []norms.Entry }

func (f rewriteNorms) AdoptedForProject(context.Context, store.UUID) ([]norms.Entry, error) {
	return f.entries, nil
}

// rewritePromptRecorder 记录模型实际收到的提示词，供三源上下文断言。
type rewritePromptRecorder struct {
	mu    sync.Mutex
	calls []string
}

// all 把每次请求里所有 message 的文本拼起来：JSON 转义（如 <focus>）不影响断言。
func (r *rewritePromptRecorder) all() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return strings.Join(r.calls, "\n---\n")
}

func (r *rewritePromptRecorder) record(t *testing.T, body []byte) {
	t.Helper()
	var payload struct {
		Messages []struct {
			Content any `json:"content"`
		} `json:"messages"`
	}
	var text strings.Builder
	if err := json.Unmarshal(body, &payload); err == nil {
		for _, m := range payload.Messages {
			switch v := m.Content.(type) {
			case string:
				text.WriteString(v)
			case []any:
				for _, part := range v {
					if m, ok := part.(map[string]any); ok {
						if s, ok := m["text"].(string); ok {
							text.WriteString(s)
						}
					}
				}
			}
			text.WriteString("\n")
		}
	}
	r.mu.Lock()
	r.calls = append(r.calls, text.String())
	r.mu.Unlock()
}

type rewriteFixture struct {
	db      *gorm.DB
	files   *latex.FilesService
	service *agent.Service
	user    store.UUID
	project store.UUID
}

// newRewriteFixture 装配与生产一致的 Run 管线：真 SQLite、真 FilesService、脚本化模型。
func newRewriteFixture(t *testing.T, rec *rewritePromptRecorder, reply func(call int) string) rewriteFixture {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(testdb.Path(t.TempDir(), "rewrite.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	require.NoError(t, db.AutoMigrate(store.AllModels()...))

	uid, pid := store.MustNewUUID(), store.MustNewUUID()
	require.NoError(t, db.Create(&store.User{Username: "rewrite", PasswordHash: "x",
		BaseModel: store.BaseModel{ID: uid}}).Error)
	require.NoError(t, db.Create(&store.Project{Name: "RW", OwnerID: uid,
		BaseModel: store.BaseModel{ID: pid}}).Error)

	ctx := context.Background()
	stg := testutil.NewMemStorage()
	files, err := latex.NewFilesService(db, stg)
	require.NoError(t, err)
	repeated := "模型选择部分详见实验设置与结果分析章节的说明文字。"
	body := "\\section{方法}\n" + rewriteSelection + "\n\n" + repeated + "\n\n" + repeated
	_, err = files.CreateFile(ctx, pid.UUID, "main.tex", body, uid.UUID)
	require.NoError(t, err)

	// 三源之一：项目背景（写作状态的 brief）。直接落行，绕开 HTTP 层的整份状态校验。
	briefJSON, err := json.Marshal(map[string]any{
		"topic": "小样本条件下的模型训练策略", "background": "面向本科毕业设计的实证研究",
	})
	require.NoError(t, err)
	phasesJSON, err := json.Marshal(map[string]string{
		"prepare": "done", "write": "in_progress", "review": "not_started",
	})
	require.NoError(t, err)
	require.NoError(t, db.Create(&store.ProjectWritingState{
		ProjectID: pid, Brief: datatypes.JSON(briefJSON),
		Requirements: datatypes.JSON([]byte("[]")), Phases: datatypes.JSON(phasesJSON),
		CurrentPhase: "write", Revision: 1,
	}).Error)

	// 三源之二：已采用章节计划。
	artifact := store.ResearchArtifact{
		ProjectID: pid, Kind: store.ResearchArtifactChapterPlan, State: "active",
		CurrentRevision: 1, CreatedBy: uid,
	}
	require.NoError(t, db.Create(&artifact).Error)
	require.NoError(t, db.Model(&store.ResearchArtifact{}).Where("id = ?", artifact.ID).
		Update("adopted_revision", 1).Error)
	require.NoError(t, db.Create(&store.ResearchArtifactRevision{
		ArtifactID: artifact.ID, Revision: 1, PayloadJSON: []byte(rewritePlan),
		Origin: "user", Status: store.ResearchArtifactRevisionAdopted, CreatedBy: uid,
	}).Error)

	var calls int
	var mu sync.Mutex
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if rec != nil {
			rec.record(t, raw)
		}
		mu.Lock()
		calls++
		n := calls
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		flusher := w.(http.Flusher)
		write := func(v any) {
			b, _ := json.Marshal(v)
			_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
			flusher.Flush()
		}
		if args := reply(n); args != "" {
			tc := map[string]any{"id": fmt.Sprintf("p%d", n), "type": "function",
				"function": map[string]any{"name": "propose_edit", "arguments": args}}
			write(map[string]any{"id": "c", "object": "chat.completion.chunk", "choices": []any{
				map[string]any{"index": 0, "delta": map[string]any{"role": "assistant", "tool_calls": []any{tc}}},
			}})
			write(map[string]any{"id": "c", "object": "chat.completion.chunk", "choices": []any{
				map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": "tool_calls"},
			}})
		} else {
			write(map[string]any{"id": "t", "object": "chat.completion.chunk", "choices": []any{
				map[string]any{"index": 0, "delta": map[string]any{"role": "assistant", "content": "已给出改写建议。"}},
			}})
			write(map[string]any{"id": "t", "object": "chat.completion.chunk", "choices": []any{
				map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": "stop"},
			}})
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
		flusher.Flush()
	}))
	t.Cleanup(fake.Close)

	cfg := &config.Settings{
		SecretKey: "t", AgentAPIKey: "k", AgentBaseURL: fake.URL, AgentModel: "m",
		AgentAllowPrivateProviderURLs: true, AgentSuggestionEnabled: true,
		AgentSuggestionMaxIterations: 4,
	}
	rg, err := rag.NewStore(db, ragfake.New(64), "")
	require.NoError(t, err)
	svc := agent.NewService(db, stg, files, cfg, rg)
	// 三源之三：已采用规范。
	svc.Norms = rewriteNorms{entries: []norms.Entry{{
		ID: "n1", Code: "GBT7714", Version: 1, Title: "文后参考文献著录规则",
		Rule: rewriteNormRule, Source: "GB/T 7714-2015",
	}}}
	t.Cleanup(func() {
		closeCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = svc.Close(closeCtx)
	})
	return rewriteFixture{db: db, files: files, service: svc, user: uid, project: pid}
}

// client 装配真实鉴权与路由，返回发请求的闭包。
func (f rewriteFixture) client(t *testing.T) func(method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	api := httpapi.New(nil)
	agent.Mount(api.Group(httpapi.APIVersion), auth.NewService(f.db, f.service.Cfg, nil).AuthRequired(), f.service)
	token, err := auth.CreateAccessToken(f.service.Cfg.SecretKey, f.user.String(), 30)
	require.NoError(t, err)
	return func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		api.ServeHTTP(rec, req)
		return rec
	}
}

func rewriteBody(mode, instruction, requestID string) string {
	payload := map[string]any{
		"filePath": "main.tex", "paragraphText": rewriteSelection,
		"sectionPath": "第一章 / 研究方法", "trigger": "manual",
		"clientRequestId": requestID,
		"rewrite":         map[string]any{"mode": mode, "instruction": instruction},
	}
	raw, _ := json.Marshal(payload)
	return string(raw)
}

// TestRewriteRunAssemblesThreeSources：提示词必须同时含项目背景、已采用章节计划、
// 已采用规范与 <focus> 选中片段，且改写 Run 用独立会话/agent_key/prompt_version。
func TestRewriteRunAssemblesThreeSources(t *testing.T) {
	rec := &rewritePromptRecorder{}
	f := newRewriteFixture(t, rec, func(call int) string {
		if call > 1 {
			return ""
		}
		return `{"path":"main.tex","old_text":"因此本文采用分阶段训练策略来缓解这一问题",` +
			`"new_text":"因此本文采用分阶段训练策略，以缓解小样本条件下的收敛问题",` +
			`"reason":"补足因果关系，使论证更完整"}`
	})
	do := f.client(t)
	path := "/api/v1/projects/" + f.project.String() + "/agent/suggestions"

	runID := createdRunID(t, do(http.MethodPost, path, rewriteBody("expand", "", "rw-1")))
	assertRunTerminal(t, f.db, runID, agent.RunCompleted)

	var run store.AgentRun
	require.NoError(t, f.db.Where("id = ?", runID).First(&run).Error)
	assert.Equal(t, agent.RewriteTrigger, run.Trigger)
	assert.Equal(t, agent.RewriteAgentKey, run.AgentKey)
	assert.Equal(t, "rewrite-v1", run.PromptVersion)

	var conv store.AgentConversation
	require.NoError(t, f.db.Where("id = ?", run.ConversationID).First(&conv).Error)
	assert.Equal(t, "rewrite", conv.Kind, "改写用独立隐藏会话")
	listing := do(http.MethodGet, "/api/v1/projects/"+f.project.String()+"/agent/conversations", "")
	assert.NotContains(t, listing.Body.String(), conv.ID.String(), "改写会话不得出现在会话列表")

	prompt := rec.all()
	for _, want := range []string{
		"小样本条件下的模型训练策略", // 项目背景
		"研究方法",           // 已采用章节计划
		"说明训练策略与实验设置",    // 章节职责
		"N-GBT7714@v1",   // 已采用规范引用号
		rewriteSelection, // <focus> 选中片段
		"逻辑扩写",           // 改写任务
	} {
		assert.Contains(t, prompt, want, "改写提示词缺少三源上下文或任务说明")
	}

	var p store.AgentChangeProposal
	require.NoError(t, f.db.Where("run_id = ?", runID).First(&p).Error)
	assert.Equal(t, agent.ProposalPending, p.Status)
	assert.Equal(t, "rewrite", p.Origin)
	assert.Equal(t, "rewrite", p.SuggestionKind, "改写类型由服务端固定，不采信模型自选")
	assert.Equal(t, sha256Of(rewriteSelection), p.ParagraphHash, "整个选区是后续作废旧建议的键")
}

// TestRewriteRegenerationSupersedesPending：重新生成不被去重挡住，旧待处理建议作废。
func TestRewriteRegenerationSupersedesPending(t *testing.T) {
	f := newRewriteFixture(t, nil, func(call int) string {
		if call%2 == 0 {
			return ""
		}
		return `{"path":"main.tex","old_text":"因此本文采用分阶段训练策略来缓解这一问题",` +
			`"new_text":"因此本文采用分阶段训练策略，以缓解收敛问题","reason":"表达更紧凑"}`
	})
	do := f.client(t)
	path := "/api/v1/projects/" + f.project.String() + "/agent/suggestions"

	firstRun := createdRunID(t, do(http.MethodPost, path, rewriteBody("condense", "", "rw-a")))
	assertRunTerminal(t, f.db, firstRun, agent.RunCompleted)
	var first store.AgentChangeProposal
	require.NoError(t, f.db.Where("run_id = ?", firstRun).First(&first).Error)
	require.Equal(t, agent.ProposalPending, first.Status)

	secondRun := createdRunID(t, do(http.MethodPost, path, rewriteBody("condense", "", "rw-b")))
	assertRunTerminal(t, f.db, secondRun, agent.RunCompleted)

	var second store.AgentChangeProposal
	require.NoError(t, f.db.Where("run_id = ?", secondRun).First(&second).Error)
	assert.Equal(t, agent.ProposalPending, second.Status)

	require.NoError(t, f.db.Where("id = ?", first.ID).First(&first).Error)
	assert.Equal(t, agent.ProposalDropped, first.Status, "同选区旧建议必须作废，批注栏只留最新一条")
	assert.Equal(t, "superseded", first.DropReason)
}

// TestRewriteKeepsLatexIntegrity：改写建议删掉 \cite 必须被服务端硬拒绝，不落建议。
func TestRewriteKeepsLatexIntegrity(t *testing.T) {
	f := newRewriteFixture(t, nil, func(call int) string {
		if call > 1 {
			return ""
		}
		return `{"path":"main.tex","old_text":"已有研究表明（\\cite{zhang2024}），该方法在小样本下收敛较慢",` +
			`"new_text":"已有研究表明，该方法在小样本下收敛较慢","reason":"删除引用让句子更顺"}`
	})
	do := f.client(t)
	path := "/api/v1/projects/" + f.project.String() + "/agent/suggestions"

	runID := createdRunID(t, do(http.MethodPost, path, rewriteBody("polish", "", "rw-cite")))
	assertRunTerminal(t, f.db, runID, agent.RunCompleted)

	var n int64
	require.NoError(t, f.db.Model(&store.AgentChangeProposal{}).Where("run_id = ?", runID).Count(&n).Error)
	assert.Zero(t, n, "删引用的建议不得落库")

	raw, _, _, err := f.files.GetFileRaw(context.Background(), f.project.UUID, "main.tex", f.user.UUID)
	require.NoError(t, err)
	assert.Contains(t, string(raw), `\cite{zhang2024}`, "稿件不得被改动")
}

// TestRewriteWithoutModelFailsExplicitly：模型未配置时显式中文报错，不落建议、无模板兜底。
func TestRewriteWithoutModelFailsExplicitly(t *testing.T) {
	f := newRewriteFixture(t, nil, func(int) string { return "" })
	f.service.Cfg.AgentAPIKey = ""
	f.service.Cfg.AgentModel = ""
	do := f.client(t)
	path := "/api/v1/projects/" + f.project.String() + "/agent/suggestions"

	rec := do(http.MethodPost, path, rewriteBody("polish", "", "rw-nomodel"))
	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Contains(t, rec.Body.String(), "尚未配置 AI 模型")

	var n int64
	require.NoError(t, f.db.Model(&store.AgentChangeProposal{}).Count(&n).Error)
	assert.Zero(t, n, "不得有模板兜底建议")
	var runs int64
	require.NoError(t, f.db.Model(&store.AgentRun{}).Count(&runs).Error)
	assert.Zero(t, runs, "模型不可用时不建 Run")
}

// TestRewriteRejectsBadRequests：模式与选区校验都在建 Run 之前。
func TestRewriteRejectsBadRequests(t *testing.T) {
	f := newRewriteFixture(t, nil, func(int) string { return "" })
	do := f.client(t)
	path := "/api/v1/projects/" + f.project.String() + "/agent/suggestions"

	cases := []struct {
		name string
		body string
		code int
		info string
	}{
		{"未知模式", rewriteBody("translate", "", "rw-x1"), http.StatusBadRequest, "改写方式"},
		{"自定义缺要求", rewriteBody("custom", "", "rw-x2"), http.StatusBadRequest, "具体要求"},
		{
			"选区重复",
			`{"filePath":"main.tex","paragraphText":"模型选择部分详见实验设置与结果分析章节的说明文字。","trigger":"manual","clientRequestId":"rw-x3","rewrite":{"mode":"polish"}}`,
			http.StatusConflict, "出现了多次",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := do(http.MethodPost, path, tc.body)
			assert.Equal(t, tc.code, rec.Code, rec.Body.String())
			assert.Contains(t, rec.Body.String(), tc.info)
		})
	}
	var runs int64
	require.NoError(t, f.db.Model(&store.AgentRun{}).Count(&runs).Error)
	assert.Zero(t, runs, "非法请求不得建 Run")
}
