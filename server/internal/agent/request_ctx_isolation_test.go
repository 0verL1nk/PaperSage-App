package agent

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/config"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// TestRunSurvivesRequestCancellation 是 ctx 门禁的行为侧：AST 规则只是绊线，
// 真正要守住的是「客户端断开不取消后台 Run」。准入租约的 ctx 来自请求，
// Run 的 ctx 必须来自进程级 s.runCtx（runexec.go StartRun），两者不得混用。
func TestRunSurvivesRequestCancellation(t *testing.T) {
	svc, rc := eventFixture(t)
	svc.Cfg = &config.Settings{AgentAPIKey: "fake", AgentBaseURL: "http://127.0.0.1:1", AgentModel: "fake"}
	var conv store.AgentConversation
	require.NoError(t, svc.DB.First(&conv, "id = ?", rc.ConversationID).Error)

	requestCtx, disconnect := context.WithCancel(context.Background())
	leaseCtx, release, accepted := svc.acceptRun(requestCtx)
	require.True(t, accepted)
	version := int64(0)
	result, err := svc.createRootRun(leaseCtx, conv, conv.UserID, "request-cancel", "question", FeatureKindChat, &version)
	require.NoError(t, err)
	require.True(t, result.created)

	disconnect() // 请求在 Run 启动前断开
	release()
	require.NoError(t, svc.StartRun(runContext{
		RunID: result.run.ID, ConversationID: conv.ID, ProjectID: conv.ProjectID,
		UserID: conv.UserID, Content: "question", Model: result.model, finalizeDeadline: result.finalizeDeadline,
	}))
	t.Cleanup(func() { _ = svc.Close(context.Background()) })

	var run store.AgentRun
	require.Eventually(t, func() bool {
		if dbErr := svc.DB.First(&run, "id = ?", result.run.ID).Error; dbErr != nil {
			return false
		}
		return run.Status != RunRunning
	}, 10*time.Second, 10*time.Millisecond)
	// 模型地址不可达 → failed 是预期终态；唯独不能是 cancelled——那说明请求 ctx 漏进了 Run。
	assert.NotEqual(t, RunCancelled, run.Status, "请求断开不得取消后台 Run")
	assert.Equal(t, RunFailed, run.Status)
}
