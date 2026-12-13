package agent

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/latex"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// 建议状态。
const (
	ProposalPending  = "pending"
	ProposalApplied  = "applied"
	ProposalRejected = "rejected"
	ProposalStale    = "stale"
	ProposalReverted = "reverted"
	// ProposalDropped 是审计行：结构门禁未通过，不推给用户、不计入 pending。
	ProposalDropped = "dropped"
)

// 用户忽略原因枚举（用于持续评测；可选）。
var rejectReasons = map[string]bool{
	"too_vague":        true,
	"out_of_context":   true,
	"no_change_needed": true,
	"other":            true,
}

// linkProposal 把刚产出的建议挂到发起它的工具调用上（args 里带 path）。
// 用 run + path 定位：工具是顺序执行的，同一 Run 内同路径的最新建议即本次产出。
func (s *Service) linkProposal(ctx context.Context, toolCallID, runID store.UUID, args string) {
	var in struct {
		Path string `json:"path"`
	}
	if json.Unmarshal([]byte(args), &in) == nil && in.Path != "" {
		_ = s.DB.WithContext(ctx).Model(&store.AgentChangeProposal{}).
			Where("run_id = ? AND file_path = ? AND tool_call_id IS NULL", runID, in.Path).
			Update("tool_call_id", toolCallID).Error
		return
	}
	// 某些流式 provider 不把 arguments 回填到消息里；propose_edit 每次只产出一条建议，
	// 用该 Run 最新未关联的 pending 建议兜底，避免建议卡永久不可见。
	var p store.AgentChangeProposal
	if err := s.DB.WithContext(ctx).
		Where("run_id = ? AND tool_call_id IS NULL AND status = ?", runID, ProposalPending).
		Order("created_at DESC").First(&p).Error; err == nil {
		_ = s.DB.WithContext(ctx).Model(&p).Update("tool_call_id", toolCallID).Error
	}
}

// latestPendingProposal 是该 Run 最近一条未决建议；用于 provider 未回填
// toolCallId/args 时仍能把建议事件推给前端。
func (s *Service) latestPendingProposal(ctx context.Context, runID store.UUID) (*store.AgentChangeProposal, error) {
	var p store.AgentChangeProposal
	if err := s.DB.WithContext(ctx).
		Where("run_id = ? AND status = ?", runID, ProposalPending).
		Order("created_at DESC").First(&p).Error; err != nil {
		return nil, err
	}
	return &p, nil
}

// decideProposal 是唯一的决策路径：apply / reject 两个入口共用它。
//
// 应用前必须**重新**校验（参考架构 §7：服务端应用时重新校验权限、基准版本与幂等键）：
//   - 建议仍处于 pending（幂等：重复应用被拒）
//   - 基准内容哈希与稿件当前内容一致（稿件变了则旧建议失效，不得用旧基准覆盖新内容）
//
// 返回值中的第二个值是 apply 成功时写入的完整正文：前端直接写缓存，
// 省掉一次整份回拉与随之而来的跨域预检。
func (s *Service) decideProposal(ctx context.Context, p *store.AgentChangeProposal, userID store.UUID,
	approve bool, rejectReason, rejectNote string) (*store.AgentChangeProposal, string, int, error) {
	if p.Status != ProposalPending {
		return p, "", http.StatusConflict, errors.New("proposal is not pending")
	}

	now := time.Now().UTC()
	if !approve {
		updates := map[string]any{"status": ProposalRejected, "rejected_at": now, "reject_reason": rejectReason}
		if strings.TrimSpace(rejectNote) != "" {
			updates["reject_note"] = strings.TrimSpace(rejectNote)
		}
		if err := s.DB.WithContext(ctx).Model(&store.AgentChangeProposal{}).
			Where("id = ? AND status = ?", p.ID, ProposalPending).Updates(updates).Error; err != nil {
			return nil, "", http.StatusInternalServerError, err
		}
		p.Status, p.RejectReason = ProposalRejected, rejectReason
		s.closeToolCallOf(ctx, *p)
		return p, "", http.StatusOK, nil
	}

	// 读当前稿件并比对基准版本
	f, content, err := s.readLatexForProposal(ctx, p.ProjectID, p.FilePath)
	if err != nil {
		return nil, "", http.StatusNotFound, err
	}
	sum := md5.Sum([]byte(content))
	// PostgreSQL 的 CHAR 会补空格到列宽；不 trim 会让所有建议在 PG 上恒为 stale。
	if hex.EncodeToString(sum[:]) != strings.TrimSpace(p.BaseContentHash) {
		// 稿件已变：不得用旧基准写回，标记过期，让用户重新生成
		_ = s.DB.WithContext(ctx).Model(&store.AgentChangeProposal{}).
			Where("id = ? AND status = ?", p.ID, ProposalPending).
			Update("status", ProposalStale).Error
		p.Status = ProposalStale
		return p, "", http.StatusConflict, errors.New("base content changed")
	}
	if !strings.Contains(content, p.OldText) {
		return p, "", http.StatusConflict, errors.New("anchor no longer present")
	}
	// 兜底：创建时已校验，但历史数据/旧客户端可能绕过；应用前再挡一次，
	// 绝不允许一条会删掉 \cite/\ref 或破坏公式的建议写进稿件。
	if err := latexIntegrityError(p.OldText, p.NewText); err != nil {
		return p, "", http.StatusConflict, err
	}
	newContent := strings.Replace(content, p.OldText, p.NewText, 1)
	if s.files == nil {
		// 不能静默跳过写入后仍标记为已应用——那会让"应用成功"成为谎报。
		return nil, "", http.StatusInternalServerError, errors.New("files service unavailable")
	}
	// AI 改写前自动保存当前状态；连续采纳时复用 10 分钟内的上一份，避免刷屏。
	if _, err := s.files.EnsureAutoSnapshot(ctx, p.ProjectID.UUID, userID.UUID,
		latex.ReasonProposalApply); err != nil {
		return nil, "", http.StatusInternalServerError, err
	}
	// 稿件已由归属链路读出：按记录直接写，省掉 verify + find 两次串行查询。
	if _, err := s.files.UpdateFileRecord(ctx, f, newContent, userID.UUID); err != nil {
		if errors.Is(err, latex.ErrRevisionConflict) {
			// 读到写之间被别的窗口覆盖：这条建议的基准已失效。
			_ = s.DB.WithContext(ctx).Model(&store.AgentChangeProposal{}).
				Where("id = ? AND status = ?", p.ID, ProposalPending).
				Update("status", ProposalStale).Error
			p.Status = ProposalStale
			return p, "", http.StatusConflict, errors.New("base content changed")
		}
		return nil, "", http.StatusInternalServerError, err
	}

	if err := s.DB.WithContext(ctx).Model(&store.AgentChangeProposal{}).
		Where("id = ? AND status = ?", p.ID, ProposalPending).
		Updates(map[string]any{"status": ProposalApplied, "applied_at": now}).Error; err != nil {
		return nil, "", http.StatusInternalServerError, err
	}
	p.Status = ProposalApplied
	s.closeToolCallOf(ctx, *p)
	return p, newContent, http.StatusOK, nil
}

// closeToolCallOf 建议决策后收敛其工具调用的状态机。
// 建议类工具的调用会停留在 awaiting_approval，直到用户做出决定。
func (s *Service) closeToolCallOf(ctx context.Context, p store.AgentChangeProposal) {
	if p.ToolCallID == nil {
		return
	}
	state := ToolApproved
	if p.Status != ProposalApplied {
		state = ToolDenied
	}
	_ = s.DB.WithContext(ctx).Model(&store.AgentToolCall{}).
		Where("id = ?", *p.ToolCallID).
		Updates(map[string]any{"state": state, "completed_at": time.Now().UTC()}).Error
}

func (s *Service) readLatexForProposal(ctx context.Context, projectID store.UUID, filePath string) (*store.LatexFile, string, error) {
	var f store.LatexFile
	if err := s.DB.WithContext(ctx).
		Where("project_id = ? AND file_path = ?", projectID, filePath).First(&f).Error; err != nil {
		return nil, "", err
	}
	if f.S3Key == nil {
		return &f, "", nil
	}
	b, err := s.Storage.Get(ctx, *f.S3Key)
	if err != nil {
		return nil, "", err
	}
	return &f, string(b), nil
}

// ── HTTP ────────────────────────────────────────────────────────────

// latestProposalOfCall 取某次工具调用产出的建议。
func (s *Service) latestProposalOfCall(ctx context.Context, toolCallID store.UUID) (*store.AgentChangeProposal, error) {
	var p store.AgentChangeProposal
	if err := s.DB.WithContext(ctx).Where("tool_call_id = ?", toolCallID).
		Order("created_at DESC").First(&p).Error; err != nil {
		return nil, err
	}
	return &p, nil
}

// proposalPayload 推给前端的建议形状（含 diff 锚点、三源依据与状态）。
func proposalPayload(p *store.AgentChangeProposal) gin.H {
	h := gin.H{
		"id": p.ID.String(), "filePath": p.FilePath,
		"oldText": p.OldText, "newText": p.NewText, "status": p.Status,
		"suggestionKind": p.SuggestionKind, "sectionPath": p.SectionPath,
		"origin": p.Origin, "confidence": p.Confidence, "createdAt": p.CreatedAt,
	}
	if p.Reason != nil {
		h["reason"] = *p.Reason
	}
	if p.ConfidenceReason != nil {
		h["confidenceReason"] = *p.ConfidenceReason
	}
	// 空串 = 还没跑过核查 pass，此时不推这个字段，前端也不显示任何核查结论。
	if p.Verification != "" {
		h["verification"] = p.Verification
	}
	if p.VerificationReason != nil {
		h["verificationReason"] = *p.VerificationReason
	}
	if p.RejectReason != "" {
		h["rejectReason"] = p.RejectReason
	}
	if p.RejectNote != nil {
		h["rejectNote"] = *p.RejectNote
	}
	if len(p.NormRefs) > 0 {
		var refs []normRefMeta
		if err := json.Unmarshal(p.NormRefs, &refs); err == nil && len(refs) > 0 {
			h["normRefs"] = refs
		}
	}
	if len(p.Basis) > 0 {
		var basis []proposalBasis
		if err := json.Unmarshal(p.Basis, &basis); err == nil && len(basis) > 0 {
			h["basis"] = basis
		}
	}
	return h
}

// listProposals GET /projects/:project_id/agent/proposals?status=pending
// 刷新后仍要看得到未决建议——流里推过的 part 不提供持久列表。
func (s *Service) listProposals(c *gin.Context) {
	ctx := c.Request.Context()
	uid := auth.CurrentUser(c).ID
	pid, err := parseUUIDParam(c.Param("project_id"))
	if err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	projectID := store.UUID{UUID: pid}
	var n int64
	_ = s.DB.WithContext(ctx).Model(&store.Project{}).
		Where("id = ? AND owner_id = ?", projectID, uid).Count(&n).Error
	if n == 0 {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Project not found"})
		return
	}
	q := s.DB.WithContext(ctx).Where("project_id = ?", projectID)
	if st := c.Query("status"); st != "" {
		q = q.Where("status = ?", st)
	} else {
		// 被丢弃的审计行默认不出现在用户可见列表；显式 ?status=dropped 才返回。
		q = q.Where("status <> ?", ProposalDropped)
	}
	var rows []store.AgentChangeProposal
	if err := q.Order("created_at DESC").Find(&rows).Error; err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 500, Info: "Internal server error"})
		return
	}
	out := make([]gin.H, 0, len(rows))
	for i := range rows {
		out = append(out, proposalPayload(&rows[i]))
	}
	_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK, httpapi.Success(out, ""))
}

// loadOwnedProposal 一次查询取出提案并校验项目归属（提案表无软删，项目表排除已删）。
func (s *Service) loadOwnedProposal(ctx context.Context, proposalID, uid store.UUID) (*store.AgentChangeProposal, error) {
	var p store.AgentChangeProposal
	if err := s.DB.WithContext(ctx).
		Model(&store.AgentChangeProposal{}).
		Select("agent_change_proposals.*").
		Joins("JOIN projects ON projects.id = agent_change_proposals.project_id").
		Where("agent_change_proposals.id = ? AND projects.owner_id = ? AND projects.deleted_at IS NULL", proposalID, uid).
		First(&p).Error; err != nil {
		return nil, err
	}
	return &p, nil
}

// decideProposalHandler 供 apply / reject 两个路由复用。
func (s *Service) decideProposalHandler(approve bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		uid := auth.CurrentUser(c).ID
		pid, err := parseUUIDParam(c.Param("proposal_id"))
		if err != nil {
			httpapi.WriteError(c.Writer, httpapi.ErrValidation)
			return
		}
		proposalID := store.UUID{UUID: pid}
		// 拒绝原因可选，但给了就必须是枚举值；空 body 也允许（旧客户端）。
		var req struct {
			ReasonCode string `json:"reasonCode"`
			Note       string `json:"note"`
		}
		if !approve {
			if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
				httpapi.WriteError(c.Writer, httpapi.ErrValidation)
				return
			}
			req.ReasonCode = strings.TrimSpace(req.ReasonCode)
			if req.ReasonCode != "" && !rejectReasons[req.ReasonCode] {
				httpapi.WriteError(c.Writer, httpapi.ErrValidation)
				return
			}
		}
		p, err := s.loadOwnedProposal(ctx, proposalID, uid)
		if err != nil {
			httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Proposal not found"})
			return
		}
		decided, written, code, derr := s.decideProposal(ctx, p, uid, approve, req.ReasonCode, req.Note)
		if derr != nil && code != http.StatusConflict {
			httpapi.WriteError(c.Writer, &httpapi.APIError{Code: code, Info: "Internal server error"})
			return
		}
		info := ""
		if code == http.StatusConflict {
			info = "建议已失效（稿件已变化或已处理），请重新生成"
		}
		data := gin.H{"status": decided.Status}
		if written != "" {
			// 应用后的权威正文：前端直接写缓存，不再回拉整份文件。
			data["content"] = written
		}
		_ = httpapi.WriteEnvelope(c.Writer, code, httpapi.Envelope{
			Code: code, Data: data, Info: info,
		})
	}
}

// undoProposal POST /agent/change-proposals/:proposal_id/undo
//
// 一键撤销只处理「应用后原样未动」的情形：new_text 必须仍恰好出现一次。
// 如果用户又改过那段文字（找不到或出现多次），绝不猜位置替换——返回 409
// 让用户手动回退，避免撤销把无关内容改掉。
func (s *Service) undoProposal(c *gin.Context) {
	ctx := c.Request.Context()
	uid := auth.CurrentUser(c).ID
	pid, err := parseUUIDParam(c.Param("proposal_id"))
	if err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	proposalID := store.UUID{UUID: pid}
	p, err := s.loadOwnedProposal(ctx, proposalID, uid)
	if err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Proposal not found"})
		return
	}
	if p.Status != ProposalApplied {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusConflict, Info: "只有已应用的建议可以撤销"})
		return
	}
	if s.files == nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 500, Info: "文件服务不可用，无法撤销"})
		return
	}
	f, content, err := s.readLatexForProposal(ctx, p.ProjectID, p.FilePath)
	if err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "目标文件不存在或已删除"})
		return
	}
	if p.NewText == "" || strings.Count(content, p.NewText) != 1 {
		httpapi.WriteError(c.Writer, &httpapi.APIError{
			Code: http.StatusConflict,
			Info: "稿件中已找不到唯一的新文片段（可能已被继续编辑），请手动回退这次修改",
		})
		return
	}
	restored := strings.Replace(content, p.NewText, p.OldText, 1)
	// 稿件已按归属链路读出（loadOwnedProposal 校验项目 owner），直接写记录。
	if _, err := s.files.UpdateFileRecord(ctx, f, restored, uid.UUID); err != nil {
		if errors.Is(err, latex.ErrRevisionConflict) {
			httpapi.WriteError(c.Writer, &httpapi.APIError{
				Code: http.StatusConflict, Info: "稿件刚被其他窗口修改，请刷新后手动回退"})
			return
		}
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 500, Info: "撤销写入失败，请稍后重试"})
		return
	}
	now := time.Now().UTC()
	if err := s.DB.WithContext(ctx).Model(&store.AgentChangeProposal{}).
		Where("id = ? AND status = ?", p.ID, ProposalApplied).
		Updates(map[string]any{"status": ProposalReverted, "reverted_at": now}).Error; err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 500, Info: "Internal server error"})
		return
	}
	_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK,
		httpapi.Success(gin.H{"status": ProposalReverted}, ""))
}

// approveToolCall POST /agent/tool-calls/:id/approval
//
// 状态机入口（参考架构 §8.3）：审批绑定参数哈希。本项目的审批型工具
// 都是「产出建议」，故批准即应用其建议、拒绝即驳回；未关联建议的工具调用
// 只做状态流转。
func (s *Service) approveToolCall(c *gin.Context) {
	ctx := c.Request.Context()
	uid := auth.CurrentUser(c).ID
	tid, err := parseUUIDParam(c.Param("tool_call_id"))
	if err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	var req struct {
		Decision      string `json:"decision"` // approved | denied
		ArgumentsHash string `json:"argumentsHash"`
		Comment       string `json:"comment"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	approve := req.Decision == ToolApproved
	callID := store.UUID{UUID: tid}

	var tc store.AgentToolCall
	if err := s.DB.WithContext(ctx).Where("id = ?", callID).First(&tc).Error; err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Tool call not found"})
		return
	}
	// 归属：经 Run → 会话 → 用户
	var run store.AgentRun
	if err := s.DB.WithContext(ctx).Where("id = ?", tc.RunID).First(&run).Error; err != nil {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Tool call not found"})
		return
	}
	var n int64
	_ = s.DB.WithContext(ctx).Model(&store.AgentConversation{}).
		Where("id = ? AND user_id = ?", run.ConversationID, uid).Count(&n).Error
	if n == 0 {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: 404, Info: "Tool call not found"})
		return
	}

	// 审批绑定参数哈希：参数变了旧审批自动失效
	if req.ArgumentsHash != "" && tc.ArgumentsHash != nil && req.ArgumentsHash != *tc.ArgumentsHash {
		httpapi.WriteError(c.Writer, &httpapi.APIError{Code: http.StatusConflict,
			Info: "调用参数已变化，请重新请求审批"})
		return
	}

	// 幂等：已决策过的调用不再处理
	if tc.State != ToolAwaiting {
		_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK,
			httpapi.Success(gin.H{"state": tc.State, "alreadyDecided": true}, ""))
		return
	}

	var p store.AgentChangeProposal
	if err := s.DB.WithContext(ctx).Where("tool_call_id = ?", tc.ID).First(&p).Error; err == nil {
		_, _, code, derr := s.decideProposal(ctx, &p, uid, approve, "", "")
		if derr != nil && code == http.StatusConflict {
			_ = httpapi.WriteEnvelope(c.Writer, http.StatusConflict, httpapi.Envelope{
				Code: http.StatusConflict, Data: gin.H{"status": ProposalStale},
				Info: "建议已失效（稿件已变化）",
			})
			return
		}
		_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK, httpapi.Success(gin.H{"state": ToolApproved}, ""))
		return
	}

	state := ToolDenied
	if approve {
		state = ToolApproved
	}
	_ = s.DB.WithContext(ctx).Model(&store.AgentToolCall{}).Where("id = ?", tc.ID).
		Update("state", state).Error
	_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK, httpapi.Success(gin.H{"state": state}, ""))
}
