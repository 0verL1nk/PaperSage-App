package scenario

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
)

// Mount 注册公开只读的场景配置接口。它不含用户数据，游客与登录用户消费同一份配置。
func Mount(rg *gin.RouterGroup) {
	rg.GET("/scenarios", func(c *gin.Context) {
		_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK, httpapi.Success(All(), ""))
	})
}
