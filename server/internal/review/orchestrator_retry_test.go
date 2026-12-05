package review

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"gorm.io/datatypes"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/0verL1nk/GraduateProject/server/internal/agent"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
	"github.com/0verL1nk/GraduateProject/server/internal/testdb"
)

type fakeUnitRunner struct {
	attempts int
	onStart  func(attempt int, req agent.ReviewUnitRequest)
}

func (f *fakeUnitRunner) StartReviewUnit(req agent.ReviewUnitRequest) (store.UUID, error) {
	f.attempts++
	if f.onStart != nil {
		f.onStart(f.attempts, req)
	}
	return store.MustNewUUID(), nil
}

func (f *fakeUnitRunner) CancelRun(store.UUID) bool { return true }

func newReviewDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(testdb.Path(t.TempDir(), "retry.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() { _ = sqlDB.Close() })
	require.NoError(t, db.AutoMigrate(store.AllModels()...))
	return db
}

func seedRunningUnit(t *testing.T, db *gorm.DB) (store.ReviewRun, store.ReviewUnit) {
	t.Helper()
	run := store.ReviewRun{
		ID: store.MustNewUUID(), ProjectID: store.MustNewUUID(), UserID: store.MustNewUUID(),
		ConversationID: store.MustNewUUID(), ClientRequestID: "retry-1",
		Status: store.ReviewRunRunning, ScopeJSON: datatypes.JSON(`{}`),
	}
	unit := store.ReviewUnit{
		ID: store.MustNewUUID(), ReviewRunID: run.ID, Seq: 1, Kind: "chapter", Label: "绪论",
		FilePathsJSON: datatypes.JSON(`["body/ch1.tex"]`), SectionIDsJSON: datatypes.JSON(`["s1"]`),
		DimensionsJSON: datatypes.JSON(`["evidence_support"]`), ContextJSON: datatypes.JSON(`{}`),
		InputFingerprint: "fp", Status: store.ReviewUnitPending,
		FindingsJSON: datatypes.JSON(`[]`), DimensionResultsJSON: datatypes.JSON(`[]`),
		SourcesReadJSON: datatypes.JSON(`[]`),
	}
	require.NoError(t, db.Create(&run).Error)
	require.NoError(t, db.Create(&unit).Error)
	return run, unit
}

func testRunExecutor(svc *Service, runID store.UUID) *runExecutor {
	return &runExecutor{svc: svc, runID: runID, current: map[string]store.UUID{}, results: map[string]*unitResult{}}
}

// 模型已提交并通过校验、随后 agent run 被主动取消（stopAfterSubmit）时，单元必须算成功。
func TestRunUnitSucceedsWhenSubmitAcceptedThenAgentCancelled(t *testing.T) {
	db := newReviewDB(t)
	run, unit := seedRunningUnit(t, db)
	pc := testContext()
	pc.fileByPath["body/ch1.tex"] = "\\chapter{绪论}\n本文研究样本为 120 名学生。\n样本为 80 名学生。\n"
	runner := &fakeUnitRunner{onStart: func(_ int, req agent.ReviewUnitRequest) {
		require.NoError(t, req.Spec.Submit(context.Background(), payloadFor(validFinding()), nil))
		req.OnSettled(agent.RunCancelled, "context canceled")
	}}
	svc := &Service{DB: db, Agent: runner}
	exec := testRunExecutor(svc, run.ID)

	svc.runUnit(context.Background(), exec, &run, &unit, pc, &agent.ResolvedModel{Name: "t", Model: "m"}, 5*time.Minute)

	var got store.ReviewUnit
	require.NoError(t, db.First(&got, "id = ?", unit.ID).Error)
	require.Equal(t, store.ReviewUnitSucceeded, got.Status)
	require.Equal(t, 1, runner.attempts)
}

// 第一次 agent run 被瞬时中断且没有提交报告时，应自动重试一次并成功。
func TestRunUnitRetriesTransientCancellation(t *testing.T) {
	db := newReviewDB(t)
	run, unit := seedRunningUnit(t, db)
	pc := testContext()
	pc.fileByPath["body/ch1.tex"] = "\\chapter{绪论}\n本文研究样本为 120 名学生。\n样本为 80 名学生。\n"
	runner := &fakeUnitRunner{onStart: func(attempt int, req agent.ReviewUnitRequest) {
		if attempt == 1 {
			req.OnSettled(agent.RunCancelled, "context canceled")
			return
		}
		require.NoError(t, req.Spec.Submit(context.Background(), payloadFor(validFinding()), nil))
		req.OnSettled(agent.RunCancelled, "context canceled")
	}}
	svc := &Service{DB: db, Agent: runner}
	exec := testRunExecutor(svc, run.ID)

	svc.runUnit(context.Background(), exec, &run, &unit, pc, &agent.ResolvedModel{Name: "t", Model: "m"}, 5*time.Minute)

	var got store.ReviewUnit
	require.NoError(t, db.First(&got, "id = ?", unit.ID).Error)
	require.Equal(t, 2, runner.attempts)
	require.Equal(t, store.ReviewUnitSucceeded, got.Status)
}

// 取消原因要翻译成用户能懂的话，而不是永远一句「被取消或超时」。
func TestUnitUnfinishedReasonMapsCancellationCause(t *testing.T) {
	db := newReviewDB(t)
	run, unit := seedRunningUnit(t, db)
	agentRun := store.AgentRun{
		ID: store.MustNewUUID(), ConversationID: run.ConversationID, AgentKey: agent.ReviewUnitAgentKey,
		Status: agent.RunCancelled, ErrorJSON: datatypes.JSON(`{"message":"context deadline exceeded"}`),
	}
	require.NoError(t, db.Create(&agentRun).Error)
	unit.AgentRunID = &agentRun.ID
	svc := &Service{DB: db}

	reason := svc.unitUnfinishedReason(&unit)
	require.Contains(t, reason, "执行超时")
	require.Contains(t, reason, "可重试")
}
