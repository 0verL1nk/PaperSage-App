package store

import (
	"time"

	"gorm.io/datatypes"
	"gorm.io/gorm"
)

// ── Agent 运行时模型 ────────────────────────────────────────────────
// 表结构以 server/schema/tables/*.sql 为真相源；internal/store/schema_drift_test.go
// 会逐表比对模型与真相源的列集合，两处必须同时改。
// 设计依据：openspec/changes/agent-run-architecture/design.md D8。

// AgentTurn 一次用户提交。client_request_id 是幂等键：双击发送/网络重试
// 不得产生第二个 Turn，也不得触发第二次模型调用。
type AgentTurn struct {
	ID              UUID      `gorm:"column:id;primaryKey"`
	ConversationID  UUID      `gorm:"column:conversation_id;not null;uniqueIndex:uq_turn_client_request,priority:1"`
	UserMessageID   *UUID     `gorm:"column:user_message_id"`
	RootRunID       *UUID     `gorm:"column:root_run_id"`
	ClientRequestID *string   `gorm:"column:client_request_id;size:64;uniqueIndex:uq_turn_client_request,priority:2"`
	CreatedAt       time.Time `gorm:"column:created_at;autoCreateTime"`
}

func (AgentTurn) TableName() string { return "agent_turns" }

// AgentMessagePart 消息的组成部分：文本 / 工具 / 活动 / 审批 / 引用 / 大结果 / 错误。
// ordinal 决定消息内顺序，前端 Event Reducer 据此幂等归并。
type AgentMessagePart struct {
	ID          UUID           `gorm:"column:id;primaryKey"`
	MessageID   UUID           `gorm:"column:message_id;not null;uniqueIndex:uq_part_ordinal,priority:1"`
	Ordinal     int            `gorm:"column:ordinal;not null;default:0;uniqueIndex:uq_part_ordinal,priority:2"`
	Type        string         `gorm:"column:type;size:20;not null"`
	Status      string         `gorm:"column:status;size:20;not null"`
	TextContent *string        `gorm:"column:text_content"`
	ContentJSON datatypes.JSON `gorm:"column:content_json"`
	CreatedAt   time.Time      `gorm:"column:created_at;autoCreateTime"`
	CompletedAt *time.Time     `gorm:"column:completed_at"`
}

func (AgentMessagePart) TableName() string { return "agent_message_parts" }

// AgentRun 一次执行。独立于 HTTP 连接存在；parent_run_id 形成 Run 树
// （子 agent 挂子 Run，但用户始终只面对一个 Assistant）。
type AgentRun struct {
	ID              UUID   `gorm:"column:id;primaryKey"`
	ConversationID  UUID   `gorm:"column:conversation_id;not null;index:ix_runs_conversation_started,priority:1"`
	TurnID          *UUID  `gorm:"column:turn_id;index"`
	ParentRunID     *UUID  `gorm:"column:parent_run_id;index"`
	AgentKey        string `gorm:"column:agent_key;size:64;not null"`
	Status          string `gorm:"column:status;size:20;not null;index:ix_runs_lease_expiry,priority:1"`
	OutputMessageID *UUID  `gorm:"column:output_message_id"`
	ModelProvider   string `gorm:"column:model_provider;size:64;not null"`
	ModelName       string `gorm:"column:model_name;size:128;not null"`
	PromptVersion   string `gorm:"column:prompt_version;size:32;not null"`
	// Trigger：chat（用户对话）/auto（停顿自动检查）/manual（手动检查本段）。
	Trigger string `gorm:"column:trigger;size:20;not null;default:chat"`
	// FocusJSON 是建议 Run 的焦点快照（文件/章节/段落/选区与段落 hash），重试复用。
	FocusJSON datatypes.JSON `gorm:"column:focus_json"`
	// FeatureKind 是发起 Run 的产品入口（chat / cross_chapter_review），由入口显式传值。
	FeatureKind  string         `gorm:"column:feature_kind;size:32;not null;default:chat"`
	Temperature  *float64       `gorm:"column:temperature;type:decimal(4,2)"`
	LastSequence int64          `gorm:"column:last_sequence;not null;default:0"`
	ErrorJSON    datatypes.JSON `gorm:"column:error_json"`
	StartedAt    *time.Time     `gorm:"column:started_at;index:ix_runs_conversation_started,priority:2"`
	CompletedAt  *time.Time     `gorm:"column:completed_at"`
	// 兼容已部署的 0020 列；执行生命周期仍由现有模式 B 管理。
	ExecutionLeaseToken *string    `gorm:"column:execution_lease_token;size:64" json:"-"`
	ExecutionLeaseUntil *time.Time `gorm:"column:execution_lease_until;index:ix_runs_lease_expiry,priority:2" json:"-"`
	CancelRequestedAt   *time.Time `gorm:"column:cancel_requested_at" json:"-"`
	CreatedAt           time.Time  `gorm:"column:created_at;autoCreateTime"`
	UpdatedAt           time.Time  `gorm:"column:updated_at;autoUpdateTime"`
}

func (AgentRun) TableName() string { return "agent_runs" }

// AgentToolCall 工具调用的状态机记录。
// seq 取代原先「按同名工具队列配对」的脆弱约定；
// idempotency_key 防断线重试导致的副作用重复。
type AgentToolCall struct {
	ID               UUID           `gorm:"column:id;primaryKey"`
	RunID            UUID           `gorm:"column:run_id;not null;uniqueIndex:uq_tool_run_seq,priority:1"`
	Seq              int            `gorm:"column:seq;not null;default:0;uniqueIndex:uq_tool_run_seq,priority:2"`
	ToolName         string         `gorm:"column:tool_name;size:64;not null"`
	State            string         `gorm:"column:state;size:24;not null;index"`
	RiskLevel        string         `gorm:"column:risk_level;size:12;not null"`
	RequiresApproval bool           `gorm:"column:requires_approval;not null;default:false"`
	InputJSON        datatypes.JSON `gorm:"column:input_json"`
	OutputJSON       datatypes.JSON `gorm:"column:output_json"`
	ArtifactID       *UUID          `gorm:"column:artifact_id"`
	ApprovalID       *string        `gorm:"column:approval_id;size:64"`
	ArgumentsHash    *string        `gorm:"column:arguments_hash;size:64"`
	IdempotencyKey   *string        `gorm:"column:idempotency_key;size:128;uniqueIndex"`
	StartedAt        *time.Time     `gorm:"column:started_at"`
	CompletedAt      *time.Time     `gorm:"column:completed_at"`
	ErrorJSON        datatypes.JSON `gorm:"column:error_json"`
	CreatedAt        time.Time      `gorm:"column:created_at;autoCreateTime"`
}

func (AgentToolCall) TableName() string { return "agent_tool_calls" }

// AgentEvent 执行事实记录：断线恢复、审计与用量统计的来源。
// sequence 留在服务端，传输层对外用的是 AI SDK UI Message Stream Protocol。
type AgentEvent struct {
	ID             UUID           `gorm:"column:id;primaryKey"`
	ConversationID UUID           `gorm:"column:conversation_id;not null;index"`
	RunID          UUID           `gorm:"column:run_id;not null;uniqueIndex:uq_event_run_seq,priority:1"`
	Sequence       int64          `gorm:"column:sequence;not null;uniqueIndex:uq_event_run_seq,priority:2"`
	EventType      string         `gorm:"column:event_type;size:48;not null"`
	EntityType     *string        `gorm:"column:entity_type;size:32"`
	EntityID       *UUID          `gorm:"column:entity_id"`
	PayloadJSON    datatypes.JSON `gorm:"column:payload_json"`
	CreatedAt      time.Time      `gorm:"column:created_at;autoCreateTime"`
}

func (AgentEvent) TableName() string { return "agent_events" }

// AgentArtifact 工具的大结果（不进消息与模型上下文，只留摘要 + 引用）。
type AgentArtifact struct {
	ID          UUID           `gorm:"column:id;primaryKey"`
	RunID       *UUID          `gorm:"column:run_id;index"`
	ProjectID   UUID           `gorm:"column:project_id;not null;index"`
	Kind        string         `gorm:"column:kind;size:32;not null"`
	S3Key       string         `gorm:"column:s3_key;size:500;not null"`
	Mime        string         `gorm:"column:mime;size:128;not null"`
	SizeBytes   int64          `gorm:"column:size_bytes;not null;default:0"`
	SummaryJSON datatypes.JSON `gorm:"column:summary_json"`
	CreatedAt   time.Time      `gorm:"column:created_at;autoCreateTime"`
}

func (AgentArtifact) TableName() string { return "agent_artifacts" }

// AgentChangeProposal 助手对稿件的修改建议。
// 助手不写盘：base_content_hash 记的是产出建议时的稿件版本，
// 稿件一变旧建议即失效，避免用旧基准覆盖新内容。
type AgentChangeProposal struct {
	ID              UUID    `gorm:"column:id;primaryKey"`
	ProjectID       UUID    `gorm:"column:project_id;not null;index:ix_proposal_project_status,priority:1"`
	RunID           *UUID   `gorm:"column:run_id;index"`
	ToolCallID      *UUID   `gorm:"column:tool_call_id"`
	FilePath        string  `gorm:"column:file_path;size:500;not null"`
	BaseContentHash string  `gorm:"column:base_content_hash;size:64;not null"`
	OldText         string  `gorm:"column:old_text;not null"`
	NewText         string  `gorm:"column:new_text;not null"`
	Reason          *string `gorm:"column:reason"`
	// NormRefs 是模型引用、服务端按本次注入集合解析后的条款元数据（JSON 数组）。
	// 只存服务端解析出的真实条款，模型无法把未注入的内容塞进这里。
	NormRefs datatypes.JSON `gorm:"column:norm_refs;not null"`
	// Basis 是服务端解析后的三源依据（evidence/norm/plan），同样由服务端补全。
	Basis          datatypes.JSON `gorm:"column:basis;not null"`
	SuggestionKind string         `gorm:"column:suggestion_kind;size:32;not null;default:''"`
	Confidence     string         `gorm:"column:confidence;size:12;not null;default:''"`
	// ConfidenceReason：模型说明整体依据为何足够或不足，仅作展示与审计。
	ConfidenceReason *string `gorm:"column:confidence_reason"`
	// Verification 是独立核查 pass 的真模型结论：supported/partial/unsupported/
	// insufficient；核查没做成时为 unverified，理由记在 VerificationReason。
	// 与 Confidence 不是一回事：confidence 是产出建议那次调用自报的把握。
	// 空串表示这条建议还没跑过核查，与「核查过但不可用」（unverified）是两种状态。
	Verification       string  `gorm:"column:verification;size:16;not null;default:''"`
	VerificationReason *string `gorm:"column:verification_reason"`
	// 去重与定位：旧文片段 hash、焦点段落 hash、章节路径。
	AnchorHash    string `gorm:"column:anchor_hash;size:64;not null;default:''"`
	ParagraphHash string `gorm:"column:paragraph_hash;size:64;not null;default:''"`
	SectionPath   string `gorm:"column:section_path;size:500;not null;default:''"`
	// Origin：chat/auto/manual；审计字段记录丢弃与拒绝原因。
	Origin       string     `gorm:"column:origin;size:20;not null;default:chat"`
	RejectReason string     `gorm:"column:reject_reason;size:32;not null;default:''"`
	RejectNote   *string    `gorm:"column:reject_note"`
	DropReason   string     `gorm:"column:drop_reason;size:64;not null;default:''"`
	Status       string     `gorm:"column:status;size:20;not null;index:ix_proposal_project_status,priority:2"`
	AppliedAt    *time.Time `gorm:"column:applied_at"`
	RejectedAt   *time.Time `gorm:"column:rejected_at"`
	RevertedAt   *time.Time `gorm:"column:reverted_at"`
	CreatedAt    time.Time  `gorm:"column:created_at;autoCreateTime"`
}

func (AgentChangeProposal) TableName() string { return "agent_change_proposals" }

// BeforeCreate 保证 norm_refs / basis 永远是 JSON 数组：列为 NOT NULL，且读取端按数组解析。
func (p *AgentChangeProposal) BeforeCreate(*gorm.DB) error {
	if len(p.NormRefs) == 0 {
		p.NormRefs = datatypes.JSON([]byte("[]"))
	}
	if len(p.Basis) == 0 {
		p.Basis = datatypes.JSON([]byte("[]"))
	}
	return nil
}

// AgentEvidence 证据身份与版本。当前 source_version 记录检索摘录的 SHA-256，
// 不代表整个来源文档的不可变版本。source_id 是多态引用（document / latex_file /
// wiki / chunk），DB 层不设外键，由应用层保证。
type AgentEvidence struct {
	ID            UUID    `gorm:"column:id;primaryKey"`
	RunID         UUID    `gorm:"column:run_id;not null;index;uniqueIndex:uq_evidence_run_chunk_version,priority:1"`
	SourceType    string  `gorm:"column:source_type;size:20;not null;index:ix_evidence_source,priority:1"`
	SourceID      UUID    `gorm:"column:source_id;not null;index:ix_evidence_source,priority:2"`
	SourceName    string  `gorm:"column:source_name;size:255;not null;default:''"`
	SourceVersion *string `gorm:"column:source_version;size:64;uniqueIndex:uq_evidence_run_chunk_version,priority:3"`
	ChunkID       *string `gorm:"column:chunk_id;size:80;uniqueIndex:uq_evidence_run_chunk_version,priority:2"`
	Locator       *string `gorm:"column:locator;size:255"`
	Quote         *string `gorm:"column:quote"`
	// 结构化文献证据（HELE-119）：source_segment_id 沿
	// source_segments → source_extractions → source_versions → project_sources
	// 回查页码与原文；cite_key 指向 project_references。旧行保持 NULL，不伪造。
	SourceSegmentID *UUID     `gorm:"column:source_segment_id"`
	CiteKey         *string   `gorm:"column:cite_key;size:64"`
	CreatedAt       time.Time `gorm:"column:created_at;autoCreateTime"`
}

func (AgentEvidence) TableName() string { return "agent_evidence" }

// AgentWikiSource wiki 页的来源回溯：来源 ID / 版本 / 片段。
type AgentWikiSource struct {
	ID            UUID      `gorm:"column:id;primaryKey"`
	WikiPageID    UUID      `gorm:"column:wiki_page_id;not null;uniqueIndex:uq_wiki_source_trace,priority:1;index"`
	SourceType    string    `gorm:"column:source_type;size:20;not null;uniqueIndex:uq_wiki_source_trace,priority:2;index:ix_wiki_source_source,priority:1"`
	SourceID      UUID      `gorm:"column:source_id;not null;uniqueIndex:uq_wiki_source_trace,priority:3;index:ix_wiki_source_source,priority:2"`
	SourceVersion *string   `gorm:"column:source_version;size:64;uniqueIndex:uq_wiki_source_trace,priority:4"`
	ChunkID       *string   `gorm:"column:chunk_id;size:80;uniqueIndex:uq_wiki_source_trace,priority:5"`
	CreatedAt     time.Time `gorm:"column:created_at;autoCreateTime"`
}

func (AgentWikiSource) TableName() string { return "agent_wiki_sources" }
