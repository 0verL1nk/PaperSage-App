package agent

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/schema"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
	"github.com/0verL1nk/GraduateProject/server/internal/testdb"
)

// stubChatModel 是测试替身：它不判断任何东西，只回放用例给定的回复。
// 真正的判断必须来自模型——测试只验证「模型说什么就落什么、模型不成就是 unverified」。
type stubChatModel struct {
	reply string
	err   error
	calls int
	last  []*schema.Message
}

func (m *stubChatModel) Generate(_ context.Context, input []*schema.Message, _ ...model.Option) (*schema.Message, error) {
	m.calls++
	m.last = input
	if m.err != nil {
		return nil, m.err
	}
	return &schema.Message{Role: schema.Assistant, Content: m.reply}, nil
}

func (m *stubChatModel) Stream(context.Context, []*schema.Message, ...model.Option) (*schema.StreamReader[*schema.Message], error) {
	return nil, errors.New("verify 只用 Generate")
}

func verificationDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(testdb.Path(t.TempDir(), "verify.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(store.AllModels()...))
	t.Cleanup(func() {
		if sqlDB, e := db.DB(); e == nil {
			_ = sqlDB.Close()
		}
	})
	return db
}

func newPendingProposal(t *testing.T, db *gorm.DB, runID store.UUID) *store.AgentChangeProposal {
	t.Helper()
	reason := "补一句材料支撑的结论"
	basis := `[{"type":"evidence","stance":"supports","note":"原文提到该方法有效",` +
		`"quote":"实验表明该方法在多项任务上有效","sourceName":"某公开论文.pdf","locator":"p.3"}]`
	p := &store.AgentChangeProposal{
		ID: store.MustNewUUID(), ProjectID: store.MustNewUUID(), RunID: &runID,
		FilePath: "main.tex", BaseContentHash: "abc", OldText: "本文提出方法。",
		NewText: "实验表明该方法在多项任务上有效。", Reason: &reason,
		Basis: []byte(basis), SuggestionKind: "evidence_gap", Confidence: "high",
		Status: ProposalPending,
	}
	require.NoError(t, db.Create(p).Error)
	return p
}

func reloadProposal(t *testing.T, db *gorm.DB, id store.UUID) store.AgentChangeProposal {
	t.Helper()
	var got store.AgentChangeProposal
	require.NoError(t, db.Where("id = ?", id).First(&got).Error)
	return got
}

func TestVerifyProposalRecordsModelVerdict(t *testing.T) {
	db := verificationDB(t)
	runID := store.MustNewUUID()
	p := newPendingProposal(t, db, runID)

	chat := &stubChatModel{reply: `{"verification":"partial","reason":"只支持方法有效性，不支持结论强度"}`}
	require.NoError(t, verifyProposal(context.Background(), db, chat, p))

	got := reloadProposal(t, db, p.ID)
	assert.Equal(t, VerificationPartial, got.Verification)
	require.NotNil(t, got.VerificationReason)
	assert.Contains(t, *got.VerificationReason, "只支持方法有效性")

	// 核查必须带上真上下文：建议正文 + 服务端落库的依据原文都要进 prompt，
	// 否则「核查」就只是让模型凭空猜。
	require.Len(t, chat.last, 2)
	assert.Equal(t, schema.System, chat.last[0].Role)
	prompt := chat.last[1].Content
	assert.Contains(t, prompt, "实验表明该方法在多项任务上有效。")
	assert.Contains(t, prompt, "原文提到该方法有效")
	assert.Contains(t, prompt, "p.3")
}

func TestVerifyProposalAcceptsFencedJSON(t *testing.T) {
	db := verificationDB(t)
	p := newPendingProposal(t, db, store.MustNewUUID())

	chat := &stubChatModel{reply: "好的：\n```json\n{\"verification\":\"supported\",\"reason\":\"依据与改动一致\"}\n```"}
	require.NoError(t, verifyProposal(context.Background(), db, chat, p))

	assert.Equal(t, VerificationSupported, reloadProposal(t, db, p.ID).Verification)
}

func TestVerifyProposalMarksUnverifiedWhenModelMissing(t *testing.T) {
	db := verificationDB(t)
	p := newPendingProposal(t, db, store.MustNewUUID())

	require.Error(t, verifyProposal(context.Background(), db, nil, p))

	got := reloadProposal(t, db, p.ID)
	assert.Equal(t, VerificationUnverified, got.Verification)
	require.NotNil(t, got.VerificationReason)
	assert.Contains(t, *got.VerificationReason, VerificationUnavailable)
	assert.Contains(t, *got.VerificationReason, "没有经过依据核查")
}

func TestVerifyProposalMarksUnverifiedWhenModelFails(t *testing.T) {
	db := verificationDB(t)
	p := newPendingProposal(t, db, store.MustNewUUID())

	chat := &stubChatModel{err: errors.New("upstream 502")}
	require.Error(t, verifyProposal(context.Background(), db, chat, p))

	got := reloadProposal(t, db, p.ID)
	assert.Equal(t, VerificationUnverified, got.Verification)
	assert.Contains(t, *got.VerificationReason, VerificationUnavailable)
}

func TestVerifyProposalMarksUnverifiedOnUnusableOutput(t *testing.T) {
	cases := []struct {
		name  string
		reply string
	}{
		{name: "不是 JSON", reply: "这条建议看起来还行"},
		{name: "结论不在枚举内", reply: `{"verification":"probably","reason":"感觉可以"}`},
		{name: "缺理由", reply: `{"verification":"supported"}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db := verificationDB(t)
			p := newPendingProposal(t, db, store.MustNewUUID())

			require.Error(t, verifyProposal(context.Background(), db, &stubChatModel{reply: tc.reply}, p))

			got := reloadProposal(t, db, p.ID)
			assert.Equal(t, VerificationUnverified, got.Verification)
			assert.Contains(t, *got.VerificationReason, VerificationUnavailable)
		})
	}
}

func TestVerifyRunProposalsSkipsAlreadyVerified(t *testing.T) {
	db := verificationDB(t)
	runID := store.MustNewUUID()

	done := newPendingProposal(t, db, runID)
	require.NoError(t, db.Model(&store.AgentChangeProposal{}).Where("id = ?", done.ID).
		Update("verification", VerificationSupported).Error)

	fresh := newPendingProposal(t, db, runID)
	otherRun := newPendingProposal(t, db, store.MustNewUUID())

	chat := &stubChatModel{reply: `{"verification":"unsupported","reason":"依据与改动不符"}`}
	verifyRunProposals(context.Background(), db, chat, runID)

	// 只核查本 Run 里没核查过的那条：已核查的不重复问、别的 Run 的不越界。
	assert.Equal(t, 1, chat.calls)
	assert.Equal(t, VerificationUnsupported, reloadProposal(t, db, fresh.ID).Verification)
	assert.Equal(t, VerificationSupported, reloadProposal(t, db, done.ID).Verification)
	assert.Empty(t, reloadProposal(t, db, otherRun.ID).Verification)
}

func TestVerifyRunProposalsSkipsProposalsWithoutBasis(t *testing.T) {
	db := verificationDB(t)
	runID := store.MustNewUUID()

	// 用户主动要求的改写不设依据门槛，也就没有「依据是否支持」可核。
	bare := &store.AgentChangeProposal{
		ID: store.MustNewUUID(), ProjectID: store.MustNewUUID(), RunID: &runID,
		FilePath: "main.tex", BaseContentHash: "abc", OldText: "旧", NewText: "新",
		SuggestionKind: RewriteSuggestionKind, Status: ProposalPending,
	}
	require.NoError(t, db.Create(bare).Error)

	chat := &stubChatModel{reply: `{"verification":"insufficient","reason":"没有依据"}`}
	verifyRunProposals(context.Background(), db, chat, runID)

	assert.Equal(t, 0, chat.calls, "没有声明依据的建议不占用核查预算")
	assert.Empty(t, reloadProposal(t, db, bare.ID).Verification)
}

func TestVerificationPromptSaysWhenBasisMissing(t *testing.T) {
	p := &store.AgentChangeProposal{OldText: "旧", NewText: "新"}
	assert.Contains(t, verificationPrompt(p), "没有声明任何依据")
}

func TestExtractJSONObject(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
	}{
		{name: "纯对象", in: `{"a":1}`, want: `{"a":1}`},
		{name: "带围栏", in: "```json\n{\"a\":1}\n```", want: `{"a":1}`},
		{name: "前后有废话", in: "结果是 {\"a\":1} 这样", want: `{"a":1}`},
		{name: "没有对象", in: "没有 JSON", want: "没有 JSON"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, strings.TrimSpace(extractJSONObject(tc.in)))
		})
	}
}
