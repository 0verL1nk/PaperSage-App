package store

import (
	"context"
	"sync/atomic"

	"gorm.io/gorm"
)

// 请求作用域的 SQL 计数：远程 PostgreSQL 上每条 SQL 都是一次网络往返，
// 用 Server-Timing 把「一次操作几次往返」暴露给浏览器 DevTools 与探针。
// 回调只在 ctx 里挂了计数器时才累加，非请求路径（迁移、后台任务）无开销。

type queryCounterKey struct{}

type queryCounter struct{ n atomic.Int64 }

// WithQueryCounter 给请求上下文挂一个 SQL 计数器。
func WithQueryCounter(ctx context.Context) context.Context {
	return context.WithValue(ctx, queryCounterKey{}, &queryCounter{})
}

// QueryCount 返回该请求已执行的 SQL 条数；没有计数器时返回 0。
func QueryCount(ctx context.Context) int64 {
	if c, ok := ctx.Value(queryCounterKey{}).(*queryCounter); ok {
		return c.n.Load()
	}
	return 0
}

// registerQueryCounter 挂全局回调，计数发生在每次 SQL 真正执行前。
func registerQueryCounter(db *gorm.DB) {
	inc := func(d *gorm.DB) {
		if d.Statement == nil || d.Statement.Context == nil {
			return
		}
		if c, ok := d.Statement.Context.Value(queryCounterKey{}).(*queryCounter); ok {
			c.n.Add(1)
		}
	}
	_ = db.Callback().Query().Before("gorm:query").Register("papersage:count_query", inc)
	_ = db.Callback().Create().Before("gorm:create").Register("papersage:count_create", inc)
	_ = db.Callback().Update().Before("gorm:update").Register("papersage:count_update", inc)
	_ = db.Callback().Delete().Before("gorm:delete").Register("papersage:count_delete", inc)
	_ = db.Callback().Row().Before("gorm:row").Register("papersage:count_row", inc)
	_ = db.Callback().Raw().Before("gorm:raw").Register("papersage:count_raw", inc)
}
