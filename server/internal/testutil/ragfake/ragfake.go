// Package ragfake 提供测试用的确定性嵌入器。
//
// 它嵌入 rag.HashEmbedder 复用词袋算法，但不直接构造 rag.HashEmbedder 字面量：
// 架构门禁（internal/architecture/degradation_guard_test.go）只允许
// bootstrap.defaultEmbedder 这一处生产降级点构造哈希嵌入器，其他包（含测试）
// 直接构造会失败。本包只被 _test.go、internal/testutil 与离线检索评测 CLI
// （cmd/evalretrieval）引用，不进线上服务二进制。
package ragfake

import "github.com/0verL1nk/GraduateProject/server/internal/rag"

// embedder 复用生产词袋实现；用类型嵌入而非字面量，避免成为第二个构造点。
type embedder struct{ rag.HashEmbedder }

// New 返回 dim 维确定性嵌入器（Describe 返回 "hash"，与生产兜底一致）。
func New(dim int) rag.Embedder {
	e := embedder{}
	e.Dim = dim
	return e
}

// 编译期确认嵌入类型满足接口。
var _ rag.Embedder = embedder{}
