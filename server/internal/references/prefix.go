package references

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// ContextPrefix 返回 RAG 分块的确定性结构化前缀（HELE-119 §2.4）：
// `[cite_key | title | 第一作者 family, year]`。不调用模型，字段缺失即省略，
// 绝不猜测；来源未绑定结构化文献时返回空串（索引按 plain 处理）。
//
// shortcut: 前缀不含页码 p.N——RAG 分块不保留字节偏移，无法可靠映射到
// source_segments.physical_page；页码由证据卡片直接读 source_segments 提供。
// 待分块携带偏移后再补 p.N。
func (s *Service) ContextPrefix(ctx context.Context, projectID store.UUID, sourceType string, sourceID store.UUID) string {
	if sourceType != "document" {
		return "" // 目前只有文档来源会绑定结构化文献
	}
	// RAG 的 document source_id 是文档 ID，文献绑定的是 project_sources.id。
	var doc store.Document
	if err := s.DB.WithContext(ctx).Select("id", "source_id").
		Where("id = ? AND project_id = ?", sourceID, projectID).First(&doc).Error; err != nil {
		return ""
	}
	if doc.SourceID == nil {
		return ""
	}
	sourceIDValue := *doc.SourceID
	var ref store.ProjectReference
	if err := s.DB.WithContext(ctx).
		Where("project_id = ? AND linked_source_id = ?", projectID, sourceIDValue).
		Order("id").First(&ref).Error; err != nil {
		return ""
	}
	return StructuredPrefix(ref.CiteKey, ref.Title, ref.AuthorsJSON, ref.Year)
}

// StructuredPrefix 拼装确定性前缀；空字段按占位省略，不做任何推断。
func StructuredPrefix(citeKey, title string, authorsJSON []byte, year *int) string {
	parts := make([]string, 0, 3)
	if citeKey != "" {
		parts = append(parts, citeKey)
	}
	if title != "" {
		parts = append(parts, title)
	}
	who := ""
	if len(authorsJSON) > 0 {
		var authors []Author
		if err := json.Unmarshal(authorsJSON, &authors); err == nil && len(authors) > 0 {
			a := authors[0]
			who = a.Family
			if who == "" {
				who = a.Literal
			}
			if year != nil {
				who = strings.TrimSpace(fmt.Sprintf("%s, %d", who, *year))
			}
		}
	}
	if who == "" && year != nil {
		who = fmt.Sprintf("%d", *year)
	}
	if who != "" {
		parts = append(parts, who)
	}
	if len(parts) == 0 {
		return ""
	}
	return "[" + strings.Join(parts, " | ") + "]"
}
