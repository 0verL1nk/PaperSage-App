package citations

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
)

// ResolveRequest 是 /citations/resolve 的请求体。
type ResolveRequest struct {
	Identifier string `json:"identifier"`
}

// Mount 注册引用解析路由（挂在 /api/v1，需登录）。
func Mount(rg *gin.RouterGroup, authMw gin.HandlerFunc, s *Service) {
	g := rg.Group("", authMw)
	g.POST("/citations/resolve", s.resolveHandler)
}

func (s *Service) resolveHandler(c *gin.Context) {
	var req ResolveRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	out, err := s.Resolve(c.Request.Context(), auth.CurrentUser(c).ID.String(), req.Identifier)
	if err != nil {
		httpapi.WriteError(c.Writer, err)
		return
	}
	_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK, httpapi.Success(out, ""))
}
