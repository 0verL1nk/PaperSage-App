package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/schema"
	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// 建议的语义核查结论：由真模型对「这条改动有没有被它声明的依据支持」做一次
// 独立判断。与 confidence 不是一回事——confidence 是产出建议那次调用自报的
// 把握，这里把建议与依据单独拿出来再判一次，两次调用不共享上下文。
const (
	VerificationSupported    = "supported"
	VerificationPartial      = "partial"
	VerificationUnsupported  = "unsupported"
	VerificationInsufficient = "insufficient"
	// VerificationUnverified 不是模型的判断，而是「没核查成」：模型未配置、调用
	// 失败或返回不可解析。这时必须显式告诉用户「证据核查不可用」并**留在
	// unverified**——严禁退回关键词/正则/模板假装核查过（项目红线：严禁伪智能）。
	VerificationUnverified = "unverified"
)

// VerificationUnavailable 是核查不可用时给用户看的一句话开头。
const VerificationUnavailable = "证据核查不可用"

var (
	errVerificationNoModel = errors.New("no model for verification")
	errVerificationOutput  = errors.New("unparsable verification output")
)

// 模型能给出的四种判断；unverified 只由服务端在核查失败时写入。
var verificationVerdicts = map[string]bool{
	VerificationSupported:    true,
	VerificationPartial:      true,
	VerificationUnsupported:  true,
	VerificationInsufficient: true,
}

const (
	// verificationCallTimeout 是单条建议的模型预算：核查是建议的附加信息，不能拖住整轮 Run。
	verificationCallTimeout = 15 * time.Second
	// verificationPassTimeout 是一次 Run 的核查总预算（多条建议共用）。
	verificationPassTimeout = 30 * time.Second
	// verificationMaxReason 是落库理由的长度上限。
	verificationMaxReason = 200
)

const verificationSystemPrompt = `你是论文写作系统的依据核查员。你只做一件事：判断下面这条修改建议，是否被它自己声明的依据支持。
只依据给出的依据判断，不要用你自己的学科知识补充依据里没有的事实——依据里没有的内容就是没有。
结论只能取四种之一：
- supported：依据直接支持这条改动，改动内容与依据一致。
- partial：依据只支持改动的一部分，其余部分依据里没有。
- unsupported：依据与改动不符，或依据被误读、被夸大。
- insufficient：依据里没有足够信息，无法判断。
只输出一个 JSON 对象，不要写解释、不要用 Markdown 代码块：
{"verification":"supported|partial|unsupported|insufficient","reason":"一句话中文理由，说清判断是怎么来的"}`

// verifyProposal 对一条建议做独立语义核查并落库结论。
//
// 无论核查成功与否都会写入一个结论：核查不成本身就是结论
// （unverified + 「证据核查不可用」），不能让建议停在「看不出核查过没有」。
// 返回的 error 只用于日志，不代表结论没写入。
func verifyProposal(ctx context.Context, db *gorm.DB, chatModel model.BaseChatModel, p *store.AgentChangeProposal) error {
	verdict, reason, err := judgeProposal(ctx, chatModel, p)
	if err != nil {
		verdict, reason = VerificationUnverified, unavailabilityReason(err)
	}
	if updErr := db.WithContext(ctx).Model(&store.AgentChangeProposal{}).
		Where("id = ?", p.ID).
		Updates(map[string]any{"verification": verdict, "verification_reason": reason}).Error; updErr != nil {
		return updErr
	}
	p.Verification = verdict
	p.VerificationReason = &reason
	return err
}

// verifyRunProposals 是独立核查 pass：对本 Run 产出、尚未核查的待处理建议逐条核查。
// 产出建议的那次调用不参与判断——同一次调用自证「依据充分」不算核查。
func verifyRunProposals(ctx context.Context, db *gorm.DB, chatModel model.BaseChatModel, runID store.UUID) {
	var pending []store.AgentChangeProposal
	if err := db.WithContext(ctx).
		Where("run_id = ? AND status = ? AND verification = ''", runID, ProposalPending).
		Order("created_at").Find(&pending).Error; err != nil {
		slog.Warn("agent: load proposals for verification failed", "run", runID, "err", err)
		return
	}
	for i := range pending {
		if !hasDeclaredBasis(&pending[i]) {
			continue
		}
		if err := verifyProposal(ctx, db, chatModel, &pending[i]); err != nil {
			slog.Warn("agent: proposal verification unavailable",
				"run", runID, "proposal", pending[i].ID, "err", err)
		}
	}
}

// hasDeclaredBasis：只核查声明了依据的建议。用户主动要求的改写/润色本来就不以
// 依据为门槛（createProposal 对 rewrite 明确跳过依据门禁），给它们贴一条
// 「依据不足/核查不可用」只会让人以为这条没依据；空串保持「没核查过」即可。
func hasDeclaredBasis(p *store.AgentChangeProposal) bool {
	if len(p.Basis) == 0 {
		return false
	}
	var basis []proposalBasis
	if err := json.Unmarshal(p.Basis, &basis); err != nil {
		return false
	}
	return len(basis) > 0
}

// judgeProposal 是真正的模型判断；只返回模型给的四态，其它一律当失败。
func judgeProposal(ctx context.Context, chatModel model.BaseChatModel, p *store.AgentChangeProposal) (string, string, error) {
	if chatModel == nil {
		return "", "", errVerificationNoModel
	}
	callCtx, cancel := context.WithTimeout(ctx, verificationCallTimeout)
	defer cancel()

	reply, err := chatModel.Generate(callCtx, []*schema.Message{
		{Role: schema.System, Content: verificationSystemPrompt},
		{Role: schema.User, Content: verificationPrompt(p)},
	})
	if err != nil {
		return "", "", fmt.Errorf("核查模型调用失败: %w", err)
	}

	var out struct {
		Verification string `json:"verification"`
		Reason       string `json:"reason"`
	}
	if err := json.Unmarshal([]byte(extractJSONObject(reply.Content)), &out); err != nil {
		return "", "", fmt.Errorf("%w: %v", errVerificationOutput, err)
	}
	verdict := strings.ToLower(strings.TrimSpace(out.Verification))
	reason := strings.TrimSpace(out.Reason)
	if !verificationVerdicts[verdict] {
		return "", "", fmt.Errorf("%w: 结论 %q 不在允许的四种之内", errVerificationOutput, out.Verification)
	}
	if reason == "" {
		return "", "", fmt.Errorf("%w: 缺少理由", errVerificationOutput)
	}
	return verdict, truncateRunes(reason, verificationMaxReason), nil
}

// unavailabilityReason 把失败原因翻成用户能懂、可行动的一句话。
func unavailabilityReason(err error) string {
	switch {
	case errors.Is(err, errVerificationNoModel):
		return VerificationUnavailable + "：服务端当前没有可用的模型配置，这条建议没有经过依据核查。"
	case errors.Is(err, errVerificationOutput):
		return VerificationUnavailable + "：核查模型返回的内容无法解析，这条建议没有经过依据核查。"
	default:
		return VerificationUnavailable + "：核查模型调用失败，这条建议没有经过依据核查。"
	}
}

// verificationPrompt 把建议与它的依据摊平成一段文本：模型只能看到服务端落库的
// 依据（basis 由 resolveProposalBasis 核对过），看不到模型当时想引用的东西。
func verificationPrompt(p *store.AgentChangeProposal) string {
	var b strings.Builder
	fmt.Fprintf(&b, "章节：%s\n", orUnset(p.SectionPath))
	fmt.Fprintf(&b, "建议类型：%s\n", orUnset(p.SuggestionKind))
	fmt.Fprintf(&b, "建议理由：%s\n", orUnset(derefString(p.Reason)))
	fmt.Fprintf(&b, "\n原文片段：\n%s\n\n改为：\n%s\n", p.OldText, p.NewText)

	b.WriteString("\n这条建议声明的依据：\n")
	var basis []proposalBasis
	if len(p.Basis) > 0 {
		// 读不动就按「没有依据」处理：宁可判 insufficient，也不编一条依据出来。
		_ = json.Unmarshal(p.Basis, &basis)
	}
	if len(basis) == 0 {
		b.WriteString("（没有声明任何依据）\n")
		return b.String()
	}
	for i, item := range basis {
		fmt.Fprintf(&b, "%d. 类型=%s 立场=%s\n", i+1, item.Type, orUnset(item.Stance))
		writeIf(&b, "说明", item.Note)
		writeIf(&b, "逐字原文", item.Quote)
		writeIf(&b, "来源", item.SourceName)
		writeIf(&b, "位置", item.Locator)
		writeIf(&b, "规范引用号", item.Cite)
		writeIf(&b, "规范", item.NormTitle)
		writeIf(&b, "规范条款", item.NormRule)
		writeIf(&b, "计划缺口", item.Gap)
	}
	return b.String()
}

func writeIf(b *strings.Builder, label, value string) {
	if strings.TrimSpace(value) != "" {
		fmt.Fprintf(b, "   %s：%s\n", label, value)
	}
}

func orUnset(value string) string {
	if strings.TrimSpace(value) == "" {
		return "（未提供）"
	}
	return value
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
