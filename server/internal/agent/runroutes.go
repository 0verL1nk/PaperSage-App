package agent

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// createRun POST /agent/conversations/:conversation_id/runs
//
// 参考架构模式 B：先建 Run 再订阅事件。Run 立刻返回、独立于连接执行，
// 因此客户端可以在响应到达前就断开，也可以稍后另开连接订阅。
func (s *Service) createRunHandler(c *gin.Context) {
	ctx, release, accepted := s.acceptRun(c.Request.Context())
	if !accepted {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusServiceUnavailable, Info: "服务正在关闭，请稍后重试"})
		return
	}
	defer release()
	uid := auth.CurrentUser(c).ID
	cidU, err := parseUUIDParam(c.Param("conversation_id"))
	if err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	cid := store.UUID{UUID: cidU}

	var req struct {
		Content               string `json:"content"`
		ClientRequestID       string `json:"clientRequestId"`
		FeatureKind           string `json:"featureKind"`
		ExpectedThreadVersion *int64 `json:"expectedThreadVersion"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Content) == "" || len([]rune(req.ClientRequestID)) > 64 {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	if req.FeatureKind != "" && !clientSelectableFeatureKind(req.FeatureKind) {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	if req.ExpectedThreadVersion == nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusPreconditionRequired, Info: "页面上的对话信息已过期，请刷新页面后再发送"})
		return
	}

	// 会话归属（走 Model 才会带上软删过滤）
	var conv store.AgentConversation
	if err := s.DB.WithContext(ctx).
		Where("id = ? AND user_id = ?", cid, uid).First(&conv).Error; err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Conversation not found"})
		return
	}

	result, err := s.createRootRun(ctx, conv, uid, req.ClientRequestID, req.Content, normalizeFeatureKind(req.FeatureKind), req.ExpectedThreadVersion)
	if err != nil {
		s.writeRootRunError(c, cid, uid, err)
		return
	}
	if result.created {
		rc := runContext{RunID: result.run.ID, ConversationID: cid,
			ProjectID: conv.ProjectID, UserID: uid, Content: req.Content,
			FeatureKind: result.run.FeatureKind, Model: result.model, finalizeDeadline: result.finalizeDeadline}
		if err := s.StartRun(rc); err != nil {
			httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusServiceUnavailable, Info: "服务正在关闭，请稍后重试"})
			return
		}
	}
	_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK, httpapi.Success(gin.H{
		"turnId":        result.turn.ID.String(),
		"runId":         result.run.ID.String(),
		"userMessageId": result.turn.UserMessageID.String(),
		"streamUrl":     "/api/v1/agent/runs/" + result.run.ID.String() + "/events",
		"threadVersion": result.version,
	}, ""))
}

func (s *Service) writeRootRunError(c *gin.Context, cid, uid store.UUID, err error) {
	switch {
	case errors.Is(err, ErrNoModel), errors.Is(err, ErrInvalidModel):
		writeModelResolutionError(c, err)
	case errors.Is(err, errThreadConflict):
		var conv store.AgentConversation
		if e := s.DB.WithContext(c.Request.Context()).Where("id = ? AND user_id = ?", cid, uid).First(&conv).Error; e != nil {
			httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusNotFound, Info: "Conversation not found"})
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, http.StatusConflict, httpapi.Envelope{
			Code: http.StatusConflict, Data: gin.H{"threadVersion": conv.Version}, Info: "这段对话在另一个页面被修改，请刷新后重试",
		})
	case errors.Is(err, errCommitUnknown):
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusServiceUnavailable, Info: "无法确认消息是否已发出，请不要重复发送；稍后打开这段对话查看即可"})
	case errors.Is(err, errRequestConflict), errors.Is(err, errIncompleteTurn):
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusConflict, Info: "这条消息已经发送过，或之前的回答没有完成；请刷新对话后再试"})
	default:
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusInternalServerError, Info: "Internal server error"})
	}
}

// subscribeRun GET /agent/runs/:run_id/events?afterSeq=N
// 先补历史（断线重放），再跟随实时事件。
func (s *Service) subscribeRun(c *gin.Context) {
	ctx := c.Request.Context()
	uid := auth.CurrentUser(c).ID
	rid, err := parseUUIDParam(c.Param("run_id"))
	if err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	runID := store.UUID{UUID: rid}

	run, _, err := s.ownedRun(ctx, runID, uid)
	if err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Run not found"})
		return
	}
	afterSeq := int64(0)
	if v := c.Query("afterSeq"); v != "" {
		if n, e := strconv.ParseInt(v, 10, 64); e == nil && n > 0 {
			afterSeq = n
		}
	}

	sw, ok := newStreamWriter(c)
	if !ok {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 500, Info: "streaming unsupported"})
		return
	}
	_ = s.streamRun(ctx, sw, runID, run.ConversationID, afterSeq)
}

// cancelRun POST /agent/runs/:run_id/cancel
func (s *Service) cancelRun(c *gin.Context) {
	ctx := c.Request.Context()
	uid := auth.CurrentUser(c).ID
	rid, err := parseUUIDParam(c.Param("run_id"))
	if err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	runID := store.UUID{UUID: rid}
	if _, _, err := s.ownedRun(ctx, runID, uid); err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Run not found"})
		return
	}
	cancelled := s.CancelRun(runID)
	var run store.AgentRun
	// 等 Run 循环落终态再返回：客户端不必再猜“已请求取消”还是“已取消”。
	deadline := time.Now().Add(runFinalizeTimeout)
wait:
	for {
		_ = s.DB.WithContext(ctx).Select("status").Where("id = ?", runID).First(&run).Error
		if run.Status != RunRunning || time.Now().After(deadline) {
			break
		}
		select {
		case <-ctx.Done():
			break wait
		case <-time.After(100 * time.Millisecond):
		}
	}
	if run.Status == RunCancelled {
		cancelled = true
	}
	_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK,
		httpapi.Success(gin.H{"cancelled": cancelled, "status": run.Status}, ""))
}

// retryRun POST /agent/runs/:run_id/retry
// 复用同一个 Turn 新建一个 Run（重试不新增用户消息）。
func (s *Service) retryRun(c *gin.Context) {
	ctx, release, accepted := s.acceptRun(c.Request.Context())
	if !accepted {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusServiceUnavailable, Info: "服务正在关闭，请稍后重试"})
		return
	}
	defer release()
	uid := auth.CurrentUser(c).ID
	rid, err := parseUUIDParam(c.Param("run_id"))
	if err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	runID := store.UUID{UUID: rid}
	old, projID, err := s.ownedRun(ctx, runID, uid)
	if err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Run not found"})
		return
	}
	if old.Status == RunRunning {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusConflict, Info: "AI 还在回答这条消息，请等它结束后再重试"})
		return
	}
	if old.TurnID == nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 400, Info: "这条消息没有可重试的内容"})
		return
	}

	var req struct {
		ClientRequestID string `json:"clientRequestId"`
	}
	_ = c.ShouldBindJSON(&req)
	if req.ClientRequestID == "" {
		req.ClientRequestID = store.MustNewUUID().String()
	}
	key := runID.String() + ":" + req.ClientRequestID

	// 双击/并发重试只创建一个新 Run；单实例内有效，跨重启不保证。
	s.retryMu.Lock()
	defer s.retryMu.Unlock()
	if id, ok := s.retries[key]; ok {
		writeRetryResponse(c, id)
		return
	}

	// 取回该 Turn 的用户输入（内容在 parts 里）
	var content string
	var turn store.AgentTurn
	if err := s.DB.WithContext(ctx).Where("id = ?", *old.TurnID).First(&turn).Error; err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Turn not found"})
		return
	}
	if turn.UserMessageID != nil {
		var parts []store.AgentMessagePart
		_ = s.DB.WithContext(ctx).
			Where("message_id = ? AND type = ?", *turn.UserMessageID, PartText).
			Order("ordinal ASC").Find(&parts).Error
		for _, p := range parts {
			if p.TextContent != nil {
				content += *p.TextContent
			}
		}
	}

	resolved, rerr := ResolveModelWithEnv(ctx, s.DB, uid, s.Cfg)
	if rerr != nil {
		writeModelResolutionError(c, rerr)
		return
	}
	run, err := s.createRun(ctx, s.DB, old.ConversationID, *old.TurnID, AgentKeyMain, old.FeatureKind,
		resolved.Source, resolved.Model, systemPromptVersion)
	if err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 500, Info: "Internal server error"})
		return
	}
	_ = s.appendEvent(ctx, old.ConversationID, run.ID, evtRunStarted, nil)
	if err := s.StartRun(runContext{
		RunID: run.ID, ConversationID: old.ConversationID,
		ProjectID: projID, UserID: uid, Content: content,
		FeatureKind: run.FeatureKind, Model: resolved,
	}); err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusServiceUnavailable, Info: "服务正在关闭，请稍后重试"})
		return
	}
	s.retries[key] = run.ID
	writeRetryResponse(c, run.ID)
}

func writeRetryResponse(c *gin.Context, runID store.UUID) {
	_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK, httpapi.Success(gin.H{
		"runId":     runID.String(),
		"streamUrl": "/api/v1/agent/runs/" + runID.String() + "/events",
	}, ""))
}

// getArtifact GET /agent/artifacts/:artifact_id
// 取回大结果的完整内容（工具结果超阈值时已存为 artifact）。
func (s *Service) getArtifact(c *gin.Context) {
	ctx := c.Request.Context()
	uid := auth.CurrentUser(c).ID
	aid, err := parseUUIDParam(c.Param("artifact_id"))
	if err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	var art store.AgentArtifact
	if err := s.DB.WithContext(ctx).Where("id = ?", store.UUID{UUID: aid}).First(&art).Error; err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Artifact not found"})
		return
	}
	var n int64
	_ = s.DB.WithContext(ctx).Model(&store.Project{}).
		Where("id = ? AND owner_id = ?", art.ProjectID, uid).Count(&n).Error
	if n == 0 {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Artifact not found"})
		return
	}
	b, gerr := s.Storage.Get(ctx, art.S3Key)
	if gerr != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 500, Info: "Internal server error"})
		return
	}
	c.Data(http.StatusOK, art.Mime, b)
}

// ownedRun 取出属于当前用户的 Run（经会话归属校验），并带回其所属项目 id。
func (s *Service) ownedRun(ctx context.Context, runID, uid store.UUID) (*store.AgentRun, store.UUID, error) {
	var run store.AgentRun
	if err := s.DB.WithContext(ctx).Where("id = ?", runID).First(&run).Error; err != nil {
		return nil, store.UUID{}, err
	}
	var conv store.AgentConversation
	if err := s.DB.WithContext(ctx).
		Where("id = ? AND user_id = ?", run.ConversationID, uid).First(&conv).Error; err != nil {
		return nil, store.UUID{}, errors.New("run not owned")
	}
	return &run, conv.ProjectID, nil
}
