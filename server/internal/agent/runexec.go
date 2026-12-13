package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/cloudwego/eino/adk"
	"github.com/cloudwego/eino/adk/middlewares/summarization"
	"github.com/cloudwego/eino/adk/prebuilt/deep"
	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/compose"
	"github.com/cloudwego/eino/schema"
	"gorm.io/datatypes"
	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/norms"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// Run 事件类型（写入 agent_events；传输层由订阅端翻译成协议 part）。
const (
	evtRunStarted  = "run.started"
	evtTextDelta   = "text.delta"
	evtToolInput   = "tool.input"
	evtToolOutput  = "tool.output"
	evtRunError    = "error"
	evtRunFinished = "run.finished"
	// evtActivity 子 agent 活动：作为当前 Assistant 消息内的活动呈现，
	// 不另起一个顶层发言者（参考架构 §9.1 的 UI 约定）。
	evtActivity = "activity"
	// evtProposal 修改建议详情（含 diff 锚点）：前端据此渲染建议卡片。
	evtProposal = "proposal"
)

// mainAgentName 主对话 agent 的名字；子 agent 的名字与它不同，据此区分事件来源。
const mainAgentName = "papersage-writing-assistant"

// createChildRun 为一个子 agent 开子 Run，形成 Run 树。
// 子 Run 有自己的 events 与工具调用记录；父 Run 只收它的压缩结论。
func (s *Service) createChildRun(ctx context.Context, rc runContext, agentKey string) (*store.AgentRun, error) {
	now := time.Now().UTC()
	parent := rc.RunID
	child := store.AgentRun{
		ID: store.MustNewUUID(), ConversationID: rc.ConversationID,
		ParentRunID: &parent, AgentKey: agentKey,
		FeatureKind: rc.FeatureKind,
		Status:      RunRunning, StartedAt: &now,
	}
	if err := s.DB.WithContext(ctx).Create(&child).Error; err != nil {
		return nil, err
	}
	return &child, nil
}

// artifactThreshold 定义「大结果」的门槛：超过它的工具结果转存 artifact，
// 消息与事件流里只留摘要 + 取回链接（参考架构 §8.5）。
//
// 这个数字是一个可调的经验值，不是硬性契约：定在 8KB 是因为它是「一条消息里
// 放进去会让会话记录迅速膨胀、但模型又不需要逐字看到」的量级。
// 需要改就改这里一处，不要在下游再散落别的截断阈值。
const artifactThreshold = 8 * 1024

// storeArtifact 把大结果落成 artifact，返回 (摘要文本, artifactID)。
// 失败时原样返回结果——存不下来不该让整轮对话失败。
func (s *Service) storeArtifact(ctx context.Context, rc runContext, kind, content string) (string, *store.UUID) {
	if len(content) <= artifactThreshold {
		return content, nil
	}
	id := store.MustNewUUID()
	key := "projects/" + rc.ProjectID.String() + "/agent-artifacts/" + id.String()
	if err := s.Storage.Put(ctx, key, []byte(content)); err != nil {
		return content, nil
	}
	head := content
	if len(head) > 1024 {
		head = head[:1024]
	}
	art := store.AgentArtifact{
		ID: id, RunID: &rc.RunID, ProjectID: rc.ProjectID,
		Kind: kind, S3Key: key, Mime: "text/plain", SizeBytes: int64(len(content)),
	}
	if err := s.DB.WithContext(ctx).Create(&art).Error; err != nil {
		return content, nil
	}
	return fmt.Sprintf("%s\n…（完整结果 %d 字节，已存为 artifact %s，可用 GET /agent/artifacts/%s 取回）",
		head, len(content), id.String(), id.String()), &id
}

// runTimeout 是 Run 的**泄漏兜底**，不是产品层面的时长限制：
//   - 用 context.WithTimeout 而不是 Background()，是为了让卡住的模型请求
//     最终能释放（否则一个挂死的 goroutine 永远占着连接与内存）。
//   - 它是「上面还压着一层模型/HTTP 超时」时的最后一道，处于正常业务时长之上，
//     不应被当作业务语义（比如「一次对话只能跑 10 分钟」）。
const runTimeout = 30 * time.Minute

// runHub 进程内唤醒信号：让订阅端尽快感知新事件。
// 事件真相在 DB，所以多实例部署或进程重启都不会丢事件——
// hub 只影响延迟，不影响正确性。
type runHub struct {
	mu   sync.Mutex
	subs map[store.UUID]map[chan struct{}]struct{}
}

func newRunHub() *runHub {
	return &runHub{subs: map[store.UUID]map[chan struct{}]struct{}{}}
}

func (h *runHub) subscribe(runID store.UUID) (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	h.mu.Lock()
	if h.subs[runID] == nil {
		h.subs[runID] = map[chan struct{}]struct{}{}
	}
	h.subs[runID][ch] = struct{}{}
	h.mu.Unlock()
	return ch, func() {
		h.mu.Lock()
		delete(h.subs[runID], ch)
		if len(h.subs[runID]) == 0 {
			delete(h.subs, runID)
		}
		h.mu.Unlock()
	}
}

func (h *runHub) publish(runID store.UUID) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.subs[runID] {
		select {
		case ch <- struct{}{}:
		default: // 已有待处理的唤醒信号，无需堆积
		}
	}
}

// ── 执行 ────────────────────────────────────────────────────────────

// runContext 执行一个 Run 所需的一切，由调用方在创建 Run 时解析好，
// 使执行不依赖 HTTP 请求上下文（客户端断开后 Run 照常跑完）。
type runContext struct {
	RunID            store.UUID
	ConversationID   store.UUID
	ProjectID        store.UUID
	UserID           store.UUID
	Content          string
	FeatureKind      string
	Model            *ResolvedModel
	finalizeDeadline time.Time
	// Review 非空时按检查单元执行：只读工具集、锁定的单元上下文、不加载聊天历史。
	Review *ReviewUnitSpec
	// Suggestion 非空时按动态写作建议执行：锁定焦点段落、只读工具 + 建议工具。
	Suggestion *SuggestionSpec
	// OnSettled 在 Run 终态落库后回调（检查编排器据此推进，不轮询）。
	OnSettled func(status, failure string)
}

// runFinalizeTimeout is shutdown's persistence budget, not a model/iteration limit.
const runFinalizeTimeout = 5 * time.Second

var errServiceClosing = errors.New("agent service is shutting down")

// acceptRun counts creation requests as well as executions: Close must not race
// a handler that has persisted a running row but has not called StartRun yet.
func (s *Service) acceptRun(requestCtx context.Context) (context.Context, func(), bool) {
	s.cancelMu.Lock()
	defer s.cancelMu.Unlock()
	if s.closing {
		return nil, nil, false
	}
	s.runs.Add(1)
	ctx, cancel := context.WithCancel(requestCtx)
	stop := context.AfterFunc(s.runCtx, cancel)
	return ctx, func() { stop(); cancel(); s.runs.Done() }, true
}

// Close rejects new work and drains this instance's Runs. On ctx expiry it
// cancels them, then waits for bounded detached terminal writes before returning.
// The DB must remain open until Close returns. Concurrent/repeated calls are safe.
func (s *Service) Close(ctx context.Context) error {
	s.cancelMu.Lock()
	if !s.closing {
		s.closing = true
		s.drained = make(chan struct{})
		go func() {
			s.runs.Wait() // no Add can pass the admission lock after closing is set
			close(s.drained)
		}()
	}
	done := s.drained
	s.cancelMu.Unlock()

	var cause error
	select {
	case <-done:
	case <-ctx.Done():
		cause = ctx.Err()
		s.stopRuns(errServiceClosing)
		<-done
	}
	s.cancelMu.Lock()
	defer s.cancelMu.Unlock()
	return errors.Join(cause, s.closeErr)
}

func (s *Service) recordCloseError(runID store.UUID, err error) {
	if err == nil {
		return
	}
	slog.Error("agent: persist terminal state", "run_id", runID, "err", err)
	s.cancelMu.Lock()
	defer s.cancelMu.Unlock()
	if s.closeErr == nil {
		s.closeErr = err
	}
}

// StartRun executes independently of the client connection. Creation handlers
// hold an admission lease until this function has either started or finalized it.
func (s *Service) StartRun(rc runContext) error {
	s.cancelMu.Lock()
	if s.closing {
		s.cancelMu.Unlock()
		var ctx context.Context
		var cancel context.CancelFunc
		if rc.finalizeDeadline.IsZero() {
			ctx, cancel = context.WithTimeout(context.Background(), runFinalizeTimeout)
		} else {
			ctx, cancel = context.WithDeadline(context.Background(), rc.finalizeDeadline)
		}
		defer cancel()
		err := s.finalizeRun(ctx, rc, "", RunCancelled, errServiceClosing.Error())
		s.recordCloseError(rc.RunID, err)
		return errors.Join(errServiceClosing, err)
	}
	if _, exists := s.cancels[rc.RunID]; exists {
		s.cancelMu.Unlock()
		return nil
	}
	ctx, cancel := context.WithTimeout(s.runCtx, runTimeout)
	s.cancels[rc.RunID] = cancel
	s.runs.Add(1)
	s.cancelMu.Unlock()

	go func() {
		defer s.runs.Done()
		defer func() {
			s.cancelMu.Lock()
			delete(s.cancels, rc.RunID)
			s.cancelMu.Unlock()
			cancel()
			s.hub.publish(rc.RunID)
		}()
		s.ExecuteRun(ctx, rc)
	}()
	return nil
}

// CancelRun 取消一个进行中的 Run；返回它此前是否在运行。
// 「断流不等于成功，取消也不等于已撤销」：取消只终止后续步骤，
// 已经生效的写入不因此回滚（见 design D1）。
func (s *Service) CancelRun(runID store.UUID) bool {
	s.cancelMu.Lock()
	cancel, ok := s.cancels[runID]
	s.cancelMu.Unlock()
	if ok {
		cancel()
	}
	return ok
}

// ExecuteRun 跑完一次 ReAct 循环，边跑边把过程写入 agent_events 与 parts。
//
// 与旧的「在 handler 里同步跑」相比，这里刻意不碰 http.ResponseWriter：
// Run 的生死与连接无关（参考架构 §3.2 模式 B）。
func (s *Service) ExecuteRun(ctx context.Context, rc runContext) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer s.hub.publish(rc.RunID)

	textID := "text_" + rc.RunID.String()
	var final strings.Builder
	toolNames := map[string]string{}
	toolResults := 0
	childRunsByAgent := map[string]store.UUID{}
	status, failure := RunFailed, ""
	defer func() {
		cause := context.Cause(ctx)
		cancel() // stop producer/tools before committing terminal state
		if cause != nil {
			status, failure = RunCancelled, cause.Error()
		}
		finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), runFinalizeTimeout)
		defer cancel()
		s.recordCloseError(rc.RunID, s.finalizeRun(finishCtx, rc, final.String(), status, failure))
		if rc.OnSettled != nil {
			rc.OnSettled(status, failure)
		}
	}()
	fail := func(msg string) { failure = msg }

	if rc.Model == nil {
		fail("模型配置不可用")
		return
	}
	// 只有用户设置里的 base_url 属于不可信输入；服务端 env / 管理端配置由运维掌控。
	allowPrivate := s.Cfg.AgentAllowPrivateProviderURLs || (rc.Model.Source != "" && rc.Model.Source != "user-settings")
	chatModel, err := NewChatModel(ctx, rc.Model, rc.ConversationID.String(), s.Cfg.AgentModelTimeout, s.Cfg.AgentModelIdleTimeout, allowPrivate)
	if err != nil {
		fail("模型初始化失败")
		return
	}
	// 唯一埋点：主 agent、子 agent、压缩/摘要共用这一实例，全部计入同一 Run。
	chatModel = wrapUsage(chatModel, usageMeta{
		recorder: s.Usage,
		userID:   rc.UserID, projectID: rc.ProjectID, runID: rc.RunID,
		featureKind:    normalizeFeatureKind(rc.FeatureKind),
		provider:       rc.Model.Name,
		providerSource: rc.Model.Source,
		model:          rc.Model.Model,
	})

	// 工具失败要能被状态机与转录识别；错误文本只给模型看，不能当判据。
	toolFailures := &toolFailureTracker{}
	var (
		tools       []tool.BaseTool
		history     []*schema.Message
		instruction string
		subAgents   []adk.Agent
		handlers    []adk.TypedChatModelAgentMiddleware[*schema.Message]
		maxIter     = s.Cfg.AgentMaxIterations
	)
	// 规范库未注入时显式按「未接入」处理，检查报告必须如实标注，不得假装没有采用。
	normsProvider := s.Norms
	if normsProvider == nil {
		normsProvider = norms.Unavailable{}
	}
	if rc.Review != nil {
		// 检查单元：只读工具 + 服务端锁定的上下文，不加载聊天历史、不做会话压缩。
		reviewTools, terr := ReviewUnitTools(s.DB, s.Storage, rc.ProjectID, rc.Review)
		if terr != nil {
			fail("构建检查工具失败")
			return
		}
		tools = reviewTools
		instruction = rc.Review.Instruction
		history = []*schema.Message{{Role: schema.User, Content: rc.Content}}
		maxIter = s.Cfg.ReviewUnitMaxIterations
		if maxIter <= 0 {
			maxIter = reviewUnitDefaultIterations
		}
	} else if rc.Suggestion != nil {
		// 动态建议：只读 + propose_edit/skip_suggestion；锁定焦点段落，不加载聊天历史。
		suggestionTools, terr := SuggestionTools(s.DB, s.Storage, s.RAG, normsProvider,
			rc.ProjectID, rc.UserID, rc.RunID, rc.Suggestion)
		if terr != nil {
			fail("构建写作建议工具失败")
			return
		}
		tools = suggestionTools
		instruction = s.suggestionInstruction(ctx, rc)
		history = []*schema.Message{{Role: schema.User, Content: rc.Content}}
		maxIter = s.Cfg.AgentSuggestionMaxIterations
		if maxIter <= 0 {
			maxIter = suggestionDefaultIterations
		}
	} else {
		// 接近上下文窗口时先压缩较早消息；失败则由 loadHistory 的确定性裁剪兜底。
		s.maybeCompact(ctx, rc, chatModel)
		var herr error
		history, herr = s.loadHistory(ctx, rc.ConversationID, rc.ProjectID, rc.Model)
		if herr != nil {
			fail("读取历史失败")
			return
		}
		chatTools, terr := ProjectTools(s.DB, s.Storage, normsProvider, rc.ProjectID, rc.UserID, rc.RunID, s.Cfg.AgentDocumentReadLimitBytes)
		if terr != nil {
			fail("构建工具失败")
			return
		}
		tools = chatTools
		instruction = s.systemPromptFor(ctx, rc.ProjectID, rc.UserID)
		// 子 agent 交给 DeepAgent 编排：它会生成一个 `task` 工具
		// （参数 subagent_type / description），由主 agent 自主决定何时委派。
		if s.RAG != nil {
			if tcm, ok := chatModel.(model.ToolCallingChatModel); ok {
				memoryEnabled := rc.Model == nil || rc.Model.MemoryEnabled
				if sa, serr := SearchSubAgent(ctx, s.DB, s.RAG, rc.ProjectID, rc.UserID, rc.RunID, tcm, toolFailures, memoryEnabled); serr == nil {
					subAgents = append(subAgents, sa)
				}
			}
		}
		// Eino 官方 summarization 中间件负责 Run 内压缩：工具结果把上下文推过阈值时
		// 自动生成摘要；跨 Run 的摘要由 maybeCompact 持久化。摘要失败时 contextGuard
		// 退回确定性裁剪，避免一次摘要调用打断整轮对话。
		if rc.Model != nil && rc.Model.ContextWindow != nil {
			guard := &contextGuard{window: *rc.Model.ContextWindow}
			summarizer, serr := summarization.New(ctx, &summarization.Config{
				Model:           chatModel,
				Trigger:         &summarization.TriggerCondition{ContextTokens: limitsFor(*rc.Model.ContextWindow).compact},
				TokenCounter:    summarizationTokenCounter,
				UserInstruction: compactionRetentionInstruction,
			})
			if serr != nil {
				slog.Warn("summarization middleware unavailable; using deterministic trim", "err", serr)
			} else {
				guard.inner = summarizer
			}
			handlers = append(handlers, guard)
		}
	}

	// 主 agent 用 Eino prebuilt DeepAgent（ChatModelAgent + 子 agent 编排 + write_todos 规划）。
	// 不设 Backend / Shell：不注册文件系统与命令执行工具——写作应用不需要，
	// 多出一套 shell 也是我们不打算暴露的能力。
	agent, err := deep.New(ctx, &deep.Config{
		Name:        mainAgentName,
		Description: "论文写作助手（可读写项目文件与文献、触发编译）",
		ChatModel:   chatModel,
		Instruction: instruction,
		SubAgents:   subAgents,
		Handlers:    handlers,
		ToolsConfig: adk.ToolsConfig{
			// 让子 agent 的事件（带 AgentName）一并流出来：框架已经说明事件来自哪个
			// agent，不必再去解析 task 工具的参数猜目标（那是重复造轮子）。
			EmitInternalEvents: true,
			ToolsNodeConfig: compose.ToolsNodeConfig{
				Tools:               tools,
				ToolCallMiddlewares: []compose.ToolMiddleware{{Invokable: toolFailures.middleware}},
			},
		},
		// Eino 不接受 0 表示无限：这里显式传入运维配置值，达到上限时向用户明确报错。
		MaxIteration: maxIter,
		// 通用子 agent 会继承全部工具且职责不明，与「领域受限」的取向不符，不予启用
		WithoutGeneralSubAgent: true,
	})
	if err != nil {
		fail("Agent 构建失败")
		return
	}
	runner := adk.NewRunner(ctx, adk.RunnerConfig{Agent: agent, EnableStreaming: true})

	// record 只把事件写进该 Run 的日志（子 agent 的过程要留档供审计，但不推给主订阅流）。
	record := func(runID store.UUID, eventType string, payload any) {
		_ = s.appendEvent(ctx, rc.ConversationID, runID, eventType, payload)
	}
	// emit 除了留档还唤醒主 Run 的订阅者——客户端订阅的始终是主 Run。
	emit := func(runID store.UUID, eventType string, payload any) {
		record(runID, eventType, payload)
		s.hub.publish(rc.RunID)
	}

	// 子 Run：开 EmitInternalEvents 后事件自带 AgentName，框架已经告诉我们事件来自
	// 哪个 agent——因此不必解析 task 工具参数去猜目标子 agent（那是重复造轮子）。
	// 首次见到某个子 agent 就为它开一个子 Run；主 Run 结束时统一收敛。
	syncSubAgent := func(agentName string) store.UUID {
		if agentName == "" || agentName == mainAgentName {
			return store.UUID{}
		}
		if id, seen := childRunsByAgent[agentName]; seen {
			return id
		}
		child, cerr := s.createChildRun(ctx, rc, agentName)
		if cerr != nil {
			return store.UUID{}
		}
		childRunsByAgent[agentName] = child.ID
		emit(rc.RunID, evtActivity, map[string]any{
			"runId": child.ID.String(), "title": agentName,
			"status": RunRunning, "parentRunId": rc.RunID.String(),
		})
		return child.ID
	}
	toolCallRows := map[string]store.UUID{} // toolCallId → agent_tool_calls.id
	toolArgs := map[string]string{}         // toolCallId → 原始 args（关联建议时需要）
	toolSeq := 0

	// emitCalls 记录工具调用（状态机 + 幂等键），子 agent 调用另开子 Run。
	// 工具调用事件带 toolCallId：前端不再需要按同名队列配对。
	emitCalls := func(tcs []schema.ToolCall, targetRun store.UUID, silent bool) {
		for _, tc := range tcs {
			if tc.ID == "" {
				continue
			}
			// 流式 chunk 可能先给 id/name、后给完整 arguments；先更新参数表，
			// 否则 linkProposal 会拿到空 args，建议永远挂不到 tool_call 上。
			if tc.Function.Name != "" {
				toolNames[tc.ID] = tc.Function.Name
			}
			if tc.Function.Arguments != "" {
				toolArgs[tc.ID] = tc.Function.Arguments
			}
			if tc.Function.Name == "" {
				continue // 参数片段，等 name 到齐再登记调用
			}
			if _, seen := toolCallRows[tc.ID]; seen {
				continue // 流式 chunk 可能重发同一调用
			}
			toolSeq++
			args := toolArgs[tc.ID]
			if row, rerr := s.recordToolCall(ctx, s.DB, targetRun, toolSeq,
				tc.Function.Name, args); rerr == nil {
				toolCallRows[tc.ID] = row.ID
			}
			if silent {
				// 子 agent 的调用：记在子 Run 名下留档，但不推进主回答
				record(targetRun, evtToolInput, map[string]string{
					"toolCallId": tc.ID, "toolName": tc.Function.Name,
					"input": args,
				})
				continue
			}
			emit(targetRun, evtToolInput, map[string]string{
				"toolCallId": tc.ID, "toolName": tc.Function.Name,
				"input": args,
			})
		}
	}
	handleMsg := func(m *schema.Message, targetRun store.UUID, silent bool) {
		if m == nil {
			return
		}
		switch m.Role {
		case schema.Assistant:
			emitCalls(m.ToolCalls, targetRun, silent)
			// silent 时只留档，不计入主回答：子 agent 的原文不属于用户的回答
			//（用户只该看到主 agent 的结论 + 一条子任务活动）。
			if m.Content != "" {
				if silent {
					record(targetRun, evtTextDelta, map[string]string{"id": textID, "delta": m.Content})
				} else {
					final.WriteString(m.Content)
					emit(targetRun, evtTextDelta, map[string]string{"id": textID, "delta": m.Content})
				}
			}
		case schema.Tool:
			name := toolNames[m.ToolCallID]
			if name == "" {
				name = "tool"
			}
			// 大结果改存 artifact（消息与事件流里只留摘要 + 引用）；
			// 其余原样输出，不做额外字符截断——截断只会让结构化内容变成无法解析的半截文本。
			// 模型上下文由工具自身负责（如 read_document 的抽取上限）。
			res, _ := s.storeArtifact(ctx, rc, name, m.Content)
			failed := toolFailures.failedCall(m.ToolCallID)
			if rowID, ok := toolCallRows[m.ToolCallID]; ok {
				if failed {
					// 失败的工具调用不能进入审批态：否则建议卡永远等不到决定。
					s.finishToolCall(ctx, rowID, ToolFailed, res, "")
				} else if specFor(name).RequiresApproval {
					// 建议类工具：调用停在 awaiting_approval，直到用户对建议做出决定；
					// 顺带把建议挂到这次调用上（args 里带 path），并把 diff 推给前端。
					// Run 不挂起——助手已经交付了建议，等待确认的是用户而非模型。
					if args, ok := toolArgs[m.ToolCallID]; ok {
						s.linkProposal(ctx, rowID, rc.RunID, args)
					}
					s.finishToolCall(ctx, rowID, ToolAwaiting, res, "")
					p, perr := s.latestProposalOfCall(ctx, rowID)
					if perr != nil {
						p, perr = s.latestPendingProposal(ctx, rc.RunID)
					}
					if perr == nil {
						if p.ToolCallID == nil {
							_ = s.DB.WithContext(ctx).Model(&store.AgentChangeProposal{}).
								Where("id = ?", p.ID).Update("tool_call_id", rowID).Error
							p.ToolCallID = &rowID
						}
						emit(targetRun, evtProposal, proposalPayload(p))
					}
				} else {
					s.finishToolCall(ctx, rowID, ToolSucceeded, res, "")
				}
			}
			payload := map[string]string{"toolCallId": m.ToolCallID, "output": res}
			if failed {
				payload["status"] = "failed"
			}
			if silent {
				record(targetRun, evtToolOutput, payload)
			} else {
				emit(targetRun, evtToolOutput, payload)
				toolResults++
			}
		}
	}

	events := readRunEvents(ctx, runner.Run(ctx, history))
	for {
		var item runEvent
		var ok bool
		select {
		case <-ctx.Done():
			return
		case item, ok = <-events:
		}
		if ctx.Err() != nil {
			return
		}
		if !ok {
			break
		}
		ev := item.event
		// 框架标识事件来源；子 agent 的内容只留在子 Run，不混入主回答。
		targetRun, silent := rc.RunID, false
		if ev.AgentName != "" && ev.AgentName != mainAgentName {
			silent = true
			if id := syncSubAgent(ev.AgentName); id != (store.UUID{}) {
				targetRun = id
			}
		}
		if ev.Err != nil {
			// The client gets a friendly message; operators need the provider's
			// actual failure (status, error body) to diagnose configuration.
			slog.Warn("agent run failed", "run_id", rc.RunID.String(), "err", ev.Err)
			if rc.Review != nil {
				// 检查单元是后台任务：失败说明里不能出现「发送继续」这类聊天话术。
				fail(reviewUnitFailureText(ev.Err))
			} else {
				fail(friendlyErr(ev.Err))
			}
			return
		}
		if item.chunk != nil {
			chunk := item.chunk
			emitCalls(chunk.ToolCalls, targetRun, silent)
			if chunk.Content != "" {
				if silent {
					record(targetRun, evtTextDelta, map[string]string{"id": textID, "delta": chunk.Content})
				} else {
					final.WriteString(chunk.Content)
					emit(targetRun, evtTextDelta, map[string]string{"id": textID, "delta": chunk.Content})
				}
			}
		} else if ev.Output != nil && ev.Output.MessageOutput != nil {
			handleMsg(ev.Output.MessageOutput.Message, targetRun, silent)
		}
	}
	if final.Len() == 0 && toolResults == 0 {
		fail("模型未返回内容，请重试")
		return
	}
	// 独立核查 pass：真模型对本次 Run 产出的建议逐条判断「依据是否支持这条改动」。
	// 脱离请求上下文跑：客户端断开也要把结论落下——核查不成本身就是结论
	// （unverified + 「证据核查不可用」），留空会让前端以为核查过而看不到结论。
	verifyCtx, cancelVerify := context.WithTimeout(context.WithoutCancel(ctx), verificationPassTimeout)
	verifyRunProposals(verifyCtx, s.DB, chatModel, rc.RunID)
	cancelVerify()
	status = RunCompleted
}

// One reader owns Next/Recv/Close. The executor can finalize on cancellation
// even when a provider is still unwinding a blocked read; this reader never writes DB.
type runEvent struct {
	event *adk.AgentEvent
	chunk *schema.Message
}

func readRunEvents(ctx context.Context, iter *adk.AsyncIterator[*adk.AgentEvent]) <-chan runEvent {
	out := make(chan runEvent)
	go func() {
		defer close(out)
		send := func(item runEvent) bool {
			select {
			case <-ctx.Done():
				return false
			case out <- item:
				return true
			}
		}
		for {
			if ctx.Err() != nil {
				return
			}
			ev, ok := iter.Next()
			if !ok {
				return
			}
			if ev == nil {
				continue
			}
			var stream *schema.StreamReader[*schema.Message]
			if ev.Output != nil && ev.Output.MessageOutput != nil && ev.Output.MessageOutput.IsStreaming {
				stream = ev.Output.MessageOutput.MessageStream
			}
			if stream == nil {
				if !send(runEvent{event: ev}) {
					return
				}
				continue
			}
			ok = func() bool {
				defer stream.Close()
				if !send(runEvent{event: ev}) {
					return false
				}
				for {
					if ctx.Err() != nil {
						return false
					}
					chunk, err := stream.Recv()
					if errors.Is(err, io.EOF) {
						return true
					}
					if err != nil {
						failed := *ev
						failed.Err = err
						send(runEvent{event: &failed})
						return false
					}
					if chunk != nil && !send(runEvent{event: ev, chunk: chunk}) {
						return false
					}
				}
			}()
			if !ok {
				return
			}
		}
	}()
	return out
}

// persistAssistant 落库助手终答并推进会话更新时间。
func (s *Service) persistAssistant(ctx context.Context, rc runContext, parts []transcriptPart, status string) (*store.AgentMessage, error) {
	msg, err := s.createAssistantMessage(ctx, s.DB, rc.ConversationID, &rc.RunID, parts)
	if err != nil {
		return nil, err
	}
	if status != RunCompleted {
		if err := s.DB.WithContext(ctx).Model(msg).Update("status", status).Error; err != nil {
			return nil, err
		}
	}
	if err := s.DB.WithContext(ctx).Model(&store.AgentConversation{}).
		Where("id = ?", rc.ConversationID).Update("updated_at", time.Now().UTC()).Error; err != nil {
		return nil, err
	}
	return msg, nil
}

// finalizeRun commits parent/children, partial answer, and the final event together.
// Claiming only running rows prevents a late path from overwriting a terminal Run
// or emitting another completion; activities precede the stream-ending event.
func (s *Service) finalizeRun(ctx context.Context, rc runContext, content string, status, failure string) error {
	transcriptFailure := failure
	if status == RunCancelled {
		// 取消是用户动作，不把 context canceled 作为可见错误写进转录。
		transcriptFailure = ""
	}
	parts, buildErr := s.buildTranscript(ctx, rc.RunID, content, transcriptFailure)
	if buildErr != nil {
		if content != "" {
			parts = []transcriptPart{{Type: PartText, Status: "completed", Text: &content}}
		} else {
			parts = nil
		}
	}
	var messageErr error
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&store.AgentRun{}).Where("id = ? AND status = ?", rc.RunID, RunRunning).
			Updates(map[string]any{"status": status, "completed_at": time.Now().UTC()})
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		var msg *store.AgentMessage
		// Isolate message persistence so a failed answer cannot strand its Run.
		messageErr = tx.Transaction(func(msgTx *gorm.DB) error {
			var err error
			msg, err = (&Service{DB: msgTx}).persistAssistant(ctx, rc, parts, status)
			return err
		})
		updates := map[string]any{}
		if messageErr != nil {
			if status == RunCompleted {
				status = RunFailed
			}
			failure = "persist assistant message failed"
			updates["status"] = status
		} else {
			updates["output_message_id"] = msg.ID
		}
		if failure != "" {
			updates["error_json"] = datatypes.JSON(mustJSON(map[string]string{"message": failure}))
		}
		if err := tx.Model(&store.AgentRun{}).Where("id = ?", rc.RunID).Updates(updates).Error; err != nil {
			return err
		}
		var children []store.AgentRun
		if err := tx.Where("parent_run_id = ?", rc.RunID).Find(&children).Error; err != nil {
			return err
		}
		runIDs := []store.UUID{rc.RunID}
		for _, child := range children {
			id := child.ID
			runIDs = append(runIDs, id)
			if err := tx.Model(&store.AgentRun{}).Where("id = ? AND status = ?", id, RunRunning).
				Updates(map[string]any{"status": status, "completed_at": time.Now().UTC()}).Error; err != nil {
				return err
			}
			if err := s.appendEventTx(ctx, tx, rc.ConversationID, rc.RunID, evtActivity, map[string]any{
				"runId": id.String(), "title": child.AgentKey, "status": status, "parentRunId": rc.RunID.String(),
			}); err != nil {
				return err
			}
		}
		// Approval is user-owned after delivery; only unfinished execution is failed.
		if err := tx.Model(&store.AgentToolCall{}).Where("run_id IN ? AND state = ?", runIDs, ToolExecuting).
			Updates(map[string]any{"state": ToolFailed, "completed_at": time.Now().UTC()}).Error; err != nil {
			return err
		}
		if failure != "" && status == RunFailed {
			if err := s.appendEventTx(ctx, tx, rc.ConversationID, rc.RunID, evtRunError, map[string]string{"message": failure}); err != nil {
				return err
			}
		}
		return s.appendEventTx(ctx, tx, rc.ConversationID, rc.RunID, evtRunFinished, map[string]string{"status": status})
	})
	s.hub.publish(rc.RunID)
	return errors.Join(err, messageErr)
}

// ── 订阅 ────────────────────────────────────────────────────────────

// streamRun 把一个 Run 的事件从 fromSeq 之后推成 UI Message Stream part。
// 先补历史（断线重放），再跟随实时事件，直到 Run 进入终态。
func (s *Service) streamRun(ctx context.Context, sw *streamWriter, runID, convID store.UUID, fromSeq int64) error {
	wake, unsubscribe := s.hub.subscribe(runID)
	defer unsubscribe()

	// 先发 start；会话/Run id 走 data-* 扩展（协议本身没有 meta 事件）。
	sw.Start("msg_" + runID.String())
	sw.Data("conversation", map[string]string{
		"conversationId": convID.String(),
		"runId":          runID.String(),
	})

	last := fromSeq
	textOpen := false
	// 事件靠 hub 唤醒即时推送；这个轮询只是**跨进程兜底**（多实例部署时
	// 另一个实例写入的事件唤不醒本进程），故间隔取得比人眼能察觉的延迟更短即可。
	poll := time.NewTicker(500 * time.Millisecond)
	defer poll.Stop()
	ping := time.NewTicker(streamKeepAlive)
	defer ping.Stop()

	for {
		var events []store.AgentEvent
		if err := s.DB.WithContext(ctx).
			Where("run_id = ? AND sequence > ?", runID, last).
			Order("sequence ASC").Find(&events).Error; err != nil {
			return err
		}
		terminal := false
		for _, ev := range events {
			last = ev.Sequence
			sw.seq = ev.Sequence
			terminal = s.emitProtocol(sw, ev, &textOpen) || terminal
			sw.seq = 0
		}
		if terminal {
			sw.Finish()
			return nil
		}

		// 兜底：Run 已终态但**该 Run 已无更多事件可读**时才收流。
		// 不能只凭 status 就收：finishRunTx 把状态改为终态与 run.finished 落库之间
		// 存在窗口，此时收流会把「已落库但尚未读到」的终答整段丢掉（真实竞态，
		// 负载高时暴露）。判据必须是「终态 + 已读到该 Run 的最大 sequence」。
		var run store.AgentRun
		if err := s.DB.WithContext(ctx).
			Select("status", "last_sequence").Where("id = ?", runID).First(&run).Error; err != nil {
			return err
		}
		if run.Status != RunRunning && last >= run.LastSequence {
			sw.Finish()
			return nil
		}

		select {
		case <-ctx.Done():
			// 订阅端断开：只结束推送，**不取消 Run**——Run 独立于连接存在，
			// 用户可以稍后重新订阅（这正是模式 B 的意义）。
			// 要停止执行得显式 POST /runs/:id/cancel。
			return ctx.Err()
		case <-wake:
		case <-ping.C:
			sw.ping()
		case <-poll.C:
		}
	}
}

// emitProtocol 把一个事件翻译成协议 part；返回该事件是否终结了整个流。
func (s *Service) emitProtocol(sw *streamWriter, ev store.AgentEvent, textOpen *bool) bool {
	var p map[string]any
	if len(ev.PayloadJSON) > 0 {
		_ = json.Unmarshal(ev.PayloadJSON, &p)
	}
	str := func(k string) string {
		if v, ok := p[k].(string); ok {
			return v
		}
		return ""
	}
	switch ev.EventType {
	case evtTextDelta:
		id := str("id")
		if !*textOpen {
			sw.TextStart(id)
			*textOpen = true
		}
		sw.TextDelta(id, str("delta"))
	case evtToolInput:
		if *textOpen {
			sw.TextEnd(str("id"))
			*textOpen = false
		}
		sw.ToolInput(str("toolCallId"), str("toolName"))
		sw.ToolInputAvailable(str("toolCallId"), str("toolName"), str("input"))
	case evtToolOutput:
		if str("status") == "failed" {
			sw.ToolOutputError(str("toolCallId"), str("output"))
		} else {
			sw.ToolOutput(str("toolCallId"), str("output"))
		}
	case evtActivity:
		sw.Data("activity", p)
	case evtProposal:
		sw.Data("proposal", p)
	case evtRunError:
		sw.Error(str("message"))
	case evtRunFinished:
		if *textOpen {
			sw.TextEnd(str("id"))
			*textOpen = false
		}
		if str("status") == RunCancelled {
			sw.Abort("cancelled")
		}
		return true
	}
	return false
}

// ErrRunNotFound 订阅或取消一个不存在的 Run。
var ErrRunNotFound = errors.New("run not found")
