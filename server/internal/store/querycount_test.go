package store

import (
	"context"
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// Server-Timing 的 db 数必须真的按请求计数：只统计挂了计数器的 ctx，
// 其他调用（迁移、后台任务）不受影响。
func TestQueryCounterCountsOnlyTaggedContext(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	registerQueryCounter(db)

	ctx := WithQueryCounter(context.Background())
	require.Equal(t, int64(0), QueryCount(ctx))

	var one int
	require.NoError(t, db.WithContext(ctx).Raw("SELECT 1").Scan(&one).Error)
	require.GreaterOrEqual(t, QueryCount(ctx), int64(1))

	// 未挂计数器的 ctx 不 panic、也不影响已挂的那个。
	require.NoError(t, db.WithContext(context.Background()).Raw("SELECT 1").Scan(&one).Error)
	require.Equal(t, int64(0), QueryCount(context.Background()))
}
