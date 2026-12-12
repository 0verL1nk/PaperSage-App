//go:build integration

// down 迁移只用于集成测试验证：生产没有回滚入口，避免误用。
package store

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// migrateDown 把测试库回滚到空库，供 up/down/再 up 用例复用。
func migrateDown(t *testing.T, dsn string) {
	t.Helper()
	m, err := newMigrator(dsn, dialectOf(dsn), false)
	require.NoError(t, err)
	t.Cleanup(func() { _, _ = m.Close() })
	require.NoError(t, m.Down(), "全部 down 迁移必须可执行")
}
