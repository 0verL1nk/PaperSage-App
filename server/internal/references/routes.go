package references

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// Mount 注册参考文献库路由（挂在 /api/v1，需登录）。
// 权限规则与 projects/latex 一致：非本人项目一律 404，不出现 403。
func Mount(rg *gin.RouterGroup, authMw gin.HandlerFunc, s *Service) {
	g := rg.Group("/projects/:project_id/references", authMw)
	g.GET("", s.listHandler)
	g.POST("", s.createHandler)
	g.GET("/index", s.indexHandler)
	g.GET("/usage", s.usageHandler)
	g.POST("/import", s.importHandler)
	g.POST("/sync", s.syncHandler)
	g.GET("/:reference_id", s.getHandler)
	g.PATCH("/:reference_id", s.patchHandler)
	g.DELETE("/:reference_id", s.deleteHandler)
	g.POST("/:reference_id/restore", s.restoreHandler)
	g.PUT("/:reference_id/source", s.bindSourceHandler)
	g.DELETE("/:reference_id/source", s.unbindSourceHandler)
	g.POST("/:reference_id/source/reindex", s.reindexHandler)
}

// writeError 让带 data 的 409/400（冲突双方、当前修订号、被引用位置）原样返回。
func writeError(c *gin.Context, err error) {
	var de *dataError
	if errors.As(err, &de) {
		_ = httpapi.WriteEnvelope(c.Writer, de.Status, httpapi.Envelope{
			Code: de.Status, Data: de.Data, Info: de.Message,
		})
		return
	}
	httpapi.WriteError(c.Writer, err)
}

func pathUUID(c *gin.Context, param, resource string) (store.UUID, bool) {
	id, err := uuid.Parse(c.Param(param))
	if err != nil {
		writeError(c, httpapi.NotFound(resource))
		return store.UUID{}, false
	}
	return store.UUID{UUID: id}, true
}

func projectID(c *gin.Context) (store.UUID, bool) { return pathUUID(c, "project_id", "Project") }

func referenceID(c *gin.Context) (store.UUID, bool) {
	return pathUUID(c, "reference_id", "Reference")
}

func queryBool(c *gin.Context, key string) *bool {
	raw := strings.TrimSpace(c.Query(key))
	if raw == "" {
		return nil
	}
	value, err := strconv.ParseBool(raw)
	if err != nil {
		return nil
	}
	return &value
}

func queryIntPtr(c *gin.Context, key string) *int {
	raw := strings.TrimSpace(c.Query(key))
	if raw == "" {
		return nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil {
		return nil
	}
	return &value
}

func queryIntValue(c *gin.Context, key string) int {
	if v := queryIntPtr(c, key); v != nil {
		return *v
	}
	return 0
}

func respond(c *gin.Context, data any, status int) {
	_ = httpapi.WriteEnvelope(c.Writer, status, httpapi.Success(data, ""))
}

func (s *Service) listHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	uncited := queryBool(c, "uncited")
	out, err := s.List(c.Request.Context(), auth.CurrentUser(c).ID, pid, listQuery{
		State:    c.Query("state"),
		Q:        c.Query("q"),
		Year:     queryIntPtr(c, "year"),
		Linked:   queryBool(c, "linked"),
		Uncited:  uncited != nil && *uncited,
		Page:     queryIntValue(c, "page"),
		PageSize: queryIntValue(c, "pageSize"),
	})
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, out, http.StatusOK)
}

func (s *Service) createHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	var req createRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		writeError(c, httpapi.ErrValidation)
		return
	}
	item, err := s.Create(c.Request.Context(), auth.CurrentUser(c).ID, pid, req)
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, item, http.StatusOK)
}

func (s *Service) getHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	rid, ok := referenceID(c)
	if !ok {
		return
	}
	item, err := s.Get(c.Request.Context(), auth.CurrentUser(c).ID, pid, rid)
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, item, http.StatusOK)
}

func (s *Service) patchHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	rid, ok := referenceID(c)
	if !ok {
		return
	}
	var req patchRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		writeError(c, httpapi.ErrValidation)
		return
	}
	item, err := s.Patch(c.Request.Context(), auth.CurrentUser(c).ID, pid, rid, req)
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, item, http.StatusOK)
}

func (s *Service) deleteHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	rid, ok := referenceID(c)
	if !ok {
		return
	}
	force := queryBool(c, "force")
	if err := s.Delete(c.Request.Context(), auth.CurrentUser(c).ID, pid, rid, force != nil && *force); err != nil {
		writeError(c, err)
		return
	}
	respond(c, gin.H{"deleted": true}, http.StatusOK)
}

func (s *Service) restoreHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	rid, ok := referenceID(c)
	if !ok {
		return
	}
	item, err := s.Restore(c.Request.Context(), auth.CurrentUser(c).ID, pid, rid)
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, item, http.StatusOK)
}

type bindSourceRequest struct {
	SourceID string `json:"sourceId"`
}

func (s *Service) bindSourceHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	rid, ok := referenceID(c)
	if !ok {
		return
	}
	var req bindSourceRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		writeError(c, httpapi.ErrValidation)
		return
	}
	sid, err := uuid.Parse(strings.TrimSpace(req.SourceID))
	if err != nil {
		writeError(c, httpapi.NotFound("Source"))
		return
	}
	item, err := s.BindSource(c.Request.Context(), auth.CurrentUser(c).ID, pid, rid, store.UUID{UUID: sid})
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, item, http.StatusOK)
}

func (s *Service) unbindSourceHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	rid, ok := referenceID(c)
	if !ok {
		return
	}
	item, err := s.UnbindSource(c.Request.Context(), auth.CurrentUser(c).ID, pid, rid)
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, item, http.StatusOK)
}

func (s *Service) reindexHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	rid, ok := referenceID(c)
	if !ok {
		return
	}
	// 幂等：已有抽取直接返回当前状态，不重复排队。
	item, err := s.Reindex(c.Request.Context(), auth.CurrentUser(c).ID, pid, rid)
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, item, http.StatusAccepted)
}

func (s *Service) usageHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	out, err := s.Usage(c.Request.Context(), auth.CurrentUser(c).ID, pid, c.Query("referenceId"))
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, out, http.StatusOK)
}

func (s *Service) indexHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	out, err := s.Index(c.Request.Context(), auth.CurrentUser(c).ID, pid)
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, out, http.StatusOK)
}

// importHandler 限制请求体大小（路由层就截断，避免超大 JSON 进解析器）。
func (s *Service) importHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxImportBody*4)
	var req importRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		writeError(c, httpapi.BadRequest("导入内容过大或格式不正确：请把内容控制在 1 MiB 以内"))
		return
	}
	out, err := s.Import(c.Request.Context(), auth.CurrentUser(c).ID, pid, req)
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, out, http.StatusOK)
}

func (s *Service) syncHandler(c *gin.Context) {
	pid, ok := projectID(c)
	if !ok {
		return
	}
	var req syncRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		writeError(c, httpapi.ErrValidation)
		return
	}
	out, err := s.Sync(c.Request.Context(), auth.CurrentUser(c).ID, pid, req)
	if err != nil {
		writeError(c, err)
		return
	}
	respond(c, out, http.StatusOK)
}
