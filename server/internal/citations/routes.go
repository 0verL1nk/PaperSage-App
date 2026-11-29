package citations

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/0verL1nk/GraduateProject/server/internal/auth"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/ratelimit"
)

// Service 是无状态的文献元数据解析服务：限流 + 上游解析 + 条目生成。
type Service struct {
	Resolver  Resolver
	Limiter   *ratelimit.Limiter
	PerMinute int
}

// NewService 构造引用解析服务。
func NewService(resolver Resolver, perMinute int) *Service {
	if perMinute <= 0 {
		perMinute = 20
	}
	return &Service{Resolver: resolver, Limiter: ratelimit.New(), PerMinute: perMinute}
}

// ResolveEntry 是生成好的 BibTeX 条目；bibtex 为可直接写入文件的完整文本。
type ResolveEntry struct {
	Type   string            `json:"type"`
	Key    string            `json:"key"`
	Fields map[string]string `json:"fields"`
	Bibtex string            `json:"bibtex"`
}

// ResolveResult 是 POST /citations/resolve 的响应数据。
type ResolveResult struct {
	Kind     string       `json:"kind"`
	Value    string       `json:"value"`
	Entry    ResolveEntry `json:"entry"`
	Warnings []string     `json:"warnings"`
}

// RequestError 携带状态码与用户可读文案。
type RequestError struct {
	Code int
	Info string
}

func (e *RequestError) Error() string { return e.Info }

// Resolve 校验标识符、拉取权威元数据并生成条目。失败显式返回错误。
func (s *Service) Resolve(ctx context.Context, userID uuid.UUID, identifier string) (*ResolveResult, error) {
	if s.Limiter != nil && !s.Limiter.Allow("citation-resolve:"+userID.String(), s.PerMinute) {
		return nil, &RequestError{Code: http.StatusTooManyRequests, Info: "试得有点频繁，请等一分钟再试。"}
	}
	id, err := ParseIdentifier(identifier)
	if err != nil {
		return nil, err
	}
	meta, err := s.Resolver.Resolve(ctx, id)
	if err != nil {
		return nil, err
	}
	key := GenerateCiteKey(firstAuthorFamily(meta.Authors), meta.Year, meta.Title)
	entry := meta.ToEntry(key)
	return &ResolveResult{
		Kind:     string(id.Kind),
		Value:    id.Value,
		Entry:    ResolveEntry{Type: entry.Type, Key: entry.Key, Fields: entry.FieldsMap(), Bibtex: FormatEntry(entry)},
		Warnings: []string{},
	}, nil
}

// Mount 注册引用解析路由（需登录）。
func Mount(rg *gin.RouterGroup, authMw gin.HandlerFunc, s *Service) {
	g := rg.Group("/citations", authMw)
	g.POST("/resolve", s.resolve)
}

func (s *Service) resolve(c *gin.Context) {
	var req struct {
		Identifier string `json:"identifier"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		httpapi.WriteError(c.Writer, httpapi.ErrValidation)
		return
	}
	result, err := s.Resolve(c.Request.Context(), auth.CurrentUser(c).ID.UUID, req.Identifier)
	if err != nil {
		writeResolveError(c, err)
		return
	}
	_ = httpapi.WriteEnvelope(c.Writer, http.StatusOK, httpapi.Success(result, ""))
}

func writeResolveError(c *gin.Context, err error) {
	var requestErr *RequestError
	if errors.As(err, &requestErr) {
		_ = httpapi.WriteEnvelope(c.Writer, requestErr.Code, httpapi.Failure(requestErr.Code, requestErr.Info))
		return
	}
	var apiErr *httpapi.APIError
	if errors.As(err, &apiErr) {
		httpapi.WriteError(c.Writer, apiErr)
		return
	}
	switch {
	case errors.Is(err, ErrInvalidIdentifier):
		info := strings.TrimPrefix(err.Error(), ErrInvalidIdentifier.Error()+": ")
		if info == err.Error() || info == "" {
			info = "请输入有效的 DOI 或 arXiv 编号"
		}
		_ = httpapi.WriteEnvelope(c.Writer, http.StatusBadRequest, httpapi.Failure(http.StatusBadRequest, info))
	case errors.Is(err, ErrMetadataNotFound):
		_ = httpapi.WriteEnvelope(c.Writer, http.StatusNotFound,
			httpapi.Failure(http.StatusNotFound, "没有查到这篇文献。请确认编号是否完整，或换一个编号再试。"))
	case errors.Is(err, ErrMetadataUnavailable):
		_ = httpapi.WriteEnvelope(c.Writer, http.StatusBadGateway,
			httpapi.Failure(http.StatusBadGateway, "文献服务暂时没有响应。请稍后再试。"))
	default:
		slog.Error("citations: resolve failed", "err", err)
		_ = httpapi.WriteEnvelope(c.Writer, http.StatusInternalServerError,
			httpapi.Failure(http.StatusInternalServerError, "文献服务出了点问题，暂时查不到这篇。请稍后再试。"))
	}
}

func firstAuthorFamily(authors []string) string {
	if len(authors) == 0 {
		return ""
	}
	first := authors[0]
	if i := strings.Index(first, ","); i > 0 {
		return strings.TrimSpace(first[:i])
	}
	fields := strings.Fields(first)
	if len(fields) == 0 {
		return ""
	}
	return fields[len(fields)-1]
}
