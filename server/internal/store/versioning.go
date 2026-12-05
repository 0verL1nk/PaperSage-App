package store

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// ProjectSnapshot 是用户可见的「版本」：一组「文件身份 → 修订」指针。
// 不复制正文；内容由 SourceVersion 承载，恢复永远新建修订、不改写历史。
type ProjectSnapshot struct {
	ID        UUID `gorm:"primaryKey;uniqueIndex:uq_project_snapshots_id_project,priority:1"`
	ProjectID UUID `gorm:"not null;uniqueIndex:uq_project_snapshots_id_project,priority:2;uniqueIndex:uq_project_snapshots_name,priority:1;index:ix_project_snapshots_project_created,priority:1"`
	// 手动版本必填且项目内唯一；自动版本为 NULL（两库唯一键都允许多个 NULL）。
	Name *string `gorm:"size:50;uniqueIndex:uq_project_snapshots_name,priority:2"`
	// manual | auto
	Kind string `gorm:"size:16;not null"`
	// 自动版本触发原因：proposal_apply | sync_import | pre_restore | import；手动为空串。
	Reason     string    `gorm:"size:32;not null;default:''"`
	Note       *string   `gorm:"size:200"`
	FileCount  int       `gorm:"not null;default:0"`
	TotalBytes int64     `gorm:"not null;default:0"`
	CreatedBy  *UUID     `gorm:"index:ix_project_snapshots_creator"`
	CreatedAt  time.Time `gorm:"not null;autoCreateTime;index:ix_project_snapshots_project_created,priority:2"`

	Project Project `gorm:"foreignKey:ProjectID;constraint:OnDelete:CASCADE"`
}

// ProjectSnapshotFile 是版本内的一个文件身份；引用不可变修订，不存正文。
type ProjectSnapshotFile struct {
	ID              UUID    `gorm:"primaryKey"`
	SnapshotID      UUID    `gorm:"not null;uniqueIndex:uq_project_snapshot_files_snapshot_source,priority:1;uniqueIndex:uq_project_snapshot_files_snapshot_path,priority:1"`
	ProjectID       UUID    `gorm:"not null"`
	SourceID        UUID    `gorm:"not null;uniqueIndex:uq_project_snapshot_files_snapshot_source,priority:2"`
	SourceVersionID UUID    `gorm:"not null;index:ix_project_snapshot_files_version"`
	FilePath        string  `gorm:"size:500;not null;uniqueIndex:uq_project_snapshot_files_snapshot_path,priority:2"`
	ContentType     *string `gorm:"size:100"`
	SizeBytes       int64   `gorm:"not null;default:0"`

	Snapshot ProjectSnapshot `gorm:"foreignKey:SnapshotID;constraint:OnDelete:CASCADE"`
}

// LatexObjectCleanup 是对象回收队列（表在迁移 0021 已建，此前无 Go 模型）。
// 版本行删除与清理意图同事务；worker 删除对象成功后再删队列行。
type LatexObjectCleanup struct {
	ID        UUID      `gorm:"primaryKey"`
	ProjectID UUID      `gorm:"not null;index:ix_latex_object_cleanup_project_created,priority:1"`
	ObjectKey string    `gorm:"size:500;not null;uniqueIndex:uq_latex_object_cleanup_key"`
	Attempts  int64     `gorm:"not null;default:0"`
	LastError string    `gorm:"size:32;not null;default:''"`
	CreatedAt time.Time `gorm:"not null;autoCreateTime;index:ix_latex_object_cleanup_project_created,priority:2"`
	UpdatedAt time.Time `gorm:"not null;autoUpdateTime"`
}

func (m *ProjectSnapshot) BeforeCreate(*gorm.DB) error {
	if m.ID.UUID == uuid.Nil {
		m.ID = MustNewUUID()
	}
	return nil
}

func (m *ProjectSnapshotFile) BeforeCreate(*gorm.DB) error {
	if m.ID.UUID == uuid.Nil {
		m.ID = MustNewUUID()
	}
	return nil
}

func (m *LatexObjectCleanup) BeforeCreate(*gorm.DB) error {
	if m.ID.UUID == uuid.Nil {
		m.ID = MustNewUUID()
	}
	return nil
}
