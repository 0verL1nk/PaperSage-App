package httpapi

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// serverTimingMiddleware 给每个响应加 Server-Timing：app 为服务端处理耗时，
// db 为该请求实际执行的 SQL 条数。端到端慢在哪一段（链路 / 服务端 / 数据库往返）
// 因此可以在浏览器 DevTools 和探针里直接读出来，不靠猜。
func serverTimingMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		ctx := store.WithQueryCounter(c.Request.Context())
		c.Request = c.Request.WithContext(ctx)
		// 响应头一旦写出就无法再改，所以在首次 Write/WriteHeader 时注入。
		c.Writer = &timingWriter{ResponseWriter: c.Writer, ctx: ctx, start: start}
		c.Next()
	}
}

type timingWriter struct {
	gin.ResponseWriter
	ctx   context.Context
	start time.Time
	sent  bool
}

func (w *timingWriter) markTiming() {
	if w.sent {
		return
	}
	w.sent = true
	ms := float64(time.Since(w.start).Microseconds()) / 1000
	w.Header().Set("Server-Timing", fmt.Sprintf(`app;dur=%.1f, db;desc="%d queries"`, ms, store.QueryCount(w.ctx)))
}

func (w *timingWriter) WriteHeader(code int) {
	w.markTiming()
	w.ResponseWriter.WriteHeader(code)
}

func (w *timingWriter) Write(b []byte) (int, error) {
	w.markTiming()
	return w.ResponseWriter.Write(b)
}

func (w *timingWriter) WriteString(s string) (int, error) {
	w.markTiming()
	return w.ResponseWriter.WriteString(s)
}

// accessLogMiddleware 记录路由模式、状态、耗时与 SQL 条数；不记录用户、
// token、查询串或正文。SSE 长连接结束时也只记一行。
func accessLogMiddleware(logger *slog.Logger) gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		route := c.FullPath()
		if route == "" {
			route = "unmatched"
		}
		logger.Info("http_request",
			"method", c.Request.Method,
			"route", route,
			"status", c.Writer.Status(),
			"ms", float64(time.Since(start).Microseconds())/1000,
			"queries", store.QueryCount(c.Request.Context()),
		)
	}
}
