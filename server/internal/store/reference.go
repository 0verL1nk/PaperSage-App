package store

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"
)

// 参考文献聚合根（HELE-119 竖切 1）。
//
// project_references 是结构化事实源，项目内 .bib 是编译输入与交换格式；
// 二者用 sync_hash / bib_sync_hash / 文件条目哈希做可判定的三方同步，
// 不是主从覆盖关系。所有字段变更必须推进 revision，软删必须改变 deleted_seq，
// 否则 planToken（plan-v2）基线指纹无法感知跨请求改动。
const (
	ReferenceOriginDOI    = "doi"
	ReferenceOriginArxiv  = "arxiv"
	ReferenceOriginBibTeX = "bibtex"
	ReferenceOriginManual = "manual"

	ReferenceStateActive  = "active"
	ReferenceStateDeleted = "deleted"

	// 同步策略：pull=文件优先，push=DB 优先，merge=双向（默认）。
	ReferenceSyncPull  = "pull"
	ReferenceSyncPush  = "push"
	ReferenceSyncMerge = "merge"

	// 证据状态机四值；none=未绑定来源，extracting=索引中，ready=页码可用，
	// failed=索引失败（文献仍可引用，界面必须标注页码不可用）。
	ReferenceEvidenceNone       = "none"
	ReferenceEvidenceExtracting = "extracting"
	ReferenceEvidenceReady      = "ready"
	ReferenceEvidenceFailed     = "failed"

	ReferenceEvidenceSourceUnreadable = "source_unreadable"
	ReferenceEvidenceNoText           = "no_text"
	ReferenceEvidenceExtractFailed    = "extract_failed"
)

// ProjectReference 是项目内一条结构化文献。
//
// identity_hash 只用于查重候选，不设唯一约束：同一文献的预印本与正式版
// 都要能保留，是否合并由用户决定。cite_key 在活跃行内唯一（删除后同键可重建，
// 故唯一键含 deleted_seq）。
type ProjectReference struct {
	SoftDeleteModel
	ProjectID    UUID           `gorm:"column:project_id;not null;uniqueIndex:uq_project_references_cite,priority:1;index:ix_project_references_identity,priority:1;index:ix_project_references_doi,priority:1;index:ix_project_references_arxiv,priority:1;index:ix_project_references_source,priority:1"`
	CiteKey      string         `gorm:"column:cite_key;size:64;not null;uniqueIndex:uq_project_references_cite,priority:2"`
	EntryType    string         `gorm:"column:entry_type;size:32;not null;default:article"`
	Title        string         `gorm:"column:title;size:500;not null"`
	TitleNorm    string         `gorm:"column:title_norm;size:500;not null"`
	IdentityHash string         `gorm:"column:identity_hash;size:96;not null;index:ix_project_references_identity,priority:2"`
	AuthorsJSON  datatypes.JSON `gorm:"column:authors_json;not null"`
	Year         *int           `gorm:"column:year"`
	Venue        string         `gorm:"column:venue;size:300;not null;default:''"`
	DOI          *string        `gorm:"column:doi;size:128;index:ix_project_references_doi,priority:2"`
	ArxivID      *string        `gorm:"column:arxiv_id;size:64;index:ix_project_references_arxiv,priority:2"`
	// abstract NULL=没有摘要，''=有摘要但为空，二者语义可区分。
	Abstract   *string        `gorm:"column:abstract"`
	FieldsJSON datatypes.JSON `gorm:"column:fields_json;not null"`
	// raw_bibtex 仅保留导入溯源，永不参与渲染与哈希。
	RawBibtex      *string `gorm:"column:raw_bibtex"`
	BibPath        string  `gorm:"column:bib_path;size:500;not null;default:''"`
	BibSyncHash    string  `gorm:"column:bib_sync_hash;size:96;not null;default:''"`
	SyncHash       string  `gorm:"column:sync_hash;size:96;not null"`
	LinkedSourceID *UUID   `gorm:"column:linked_source_id;index:ix_project_references_source,priority:2"`
	ImportOrigin   string  `gorm:"column:import_origin;size:16;not null"`
	Revision       int64   `gorm:"column:revision;not null;default:1"`
	CreatedBy      *UUID   `gorm:"column:created_by"`
	DeletedSeq     int64   `gorm:"column:deleted_seq;not null;default:0;uniqueIndex:uq_project_references_cite,priority:3"`

	CreatedAt time.Time      `gorm:"column:created_at;not null;autoCreateTime"`
	UpdatedAt time.Time      `gorm:"column:updated_at;not null;autoUpdateTime"`
	DeletedAt SoftDeleteTime `gorm:"column:deleted_at;index"`
}

func (ProjectReference) TableName() string { return "project_references" }

func (r *ProjectReference) BeforeCreate(*gorm.DB) error {
	if r.ID.UUID == uuid.Nil {
		r.ID = UUID{UUID: uuid.Must(uuid.NewV7())}
	}
	return nil
}
