// Package citations 把 DOI / arXiv 标识解析为一条规范 BibTeX 条目。
//
// 所有出站请求只连服务端配置的 Crossref / arXiv 基础地址，并统一经过
// netguard 的拨号限制（默认禁止回环与私网），标识符只进入 path/query。
// 上游缺失任何关键字段时返回明确的错误，绝不拼造条目。
package citations

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/0verL1nk/GraduateProject/server/internal/config"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/netguard"
	"github.com/0verL1nk/GraduateProject/server/internal/ratelimit"
)

const (
	defaultMetadataTimeout  = 10 * time.Second
	defaultResolvePerMinute = 20
	defaultCacheTTL         = 10 * time.Minute
	maxCacheEntries         = 256
	maxMetadataBytes        = 2 << 20
	defaultArxivInterval    = 3 * time.Second
)

var (
	errCitationNotFound    = &httpapi.APIError{Code: http.StatusNotFound, Info: "Citation not found"}
	errMetadataUnavailable = &httpapi.APIError{Code: http.StatusFailedDependency, Info: "Citation metadata unavailable"}
	errTooManyLookups      = &httpapi.APIError{Code: http.StatusTooManyRequests, Info: "Too many citation lookups"}
)

// Service 持有出站客户端、限流器与进程内结果缓存。
type Service struct {
	crossrefBase string
	arxivBase    string
	arxivAbsBase string
	contactEmail string
	perMinute    int
	client       *http.Client
	limiter      *ratelimit.Limiter

	mu    sync.Mutex
	cache map[string]cacheEntry

	cacheTTL      time.Duration
	arxivInterval time.Duration
}

type cacheEntry struct {
	result  *Result
	expires time.Time
}

// arxivGate 串行化全部 arXiv 请求并保证请求间隔（arXiv 使用条款要求）。
var arxivGate struct {
	sync.Mutex
	last time.Time
}

// NewService 按配置装配；零值配置退回默认值（仅测试直接构造时出现）。
func NewService(cfg *config.Settings) *Service {
	timeout := cfg.CitationMetadataTimeout
	if timeout <= 0 {
		timeout = defaultMetadataTimeout
	}
	perMinute := cfg.CitationResolvePerMinute
	if perMinute <= 0 {
		perMinute = defaultResolvePerMinute
	}
	return &Service{
		crossrefBase:  strings.TrimRight(cfg.CrossrefAPIBase, "/"),
		arxivBase:     strings.TrimRight(cfg.ArxivAPIBase, "/"),
		arxivAbsBase:  strings.TrimRight(cfg.ArxivAbsBase, "/"),
		contactEmail:  strings.TrimSpace(cfg.CitationContactEmail),
		perMinute:     perMinute,
		client:        newMetadataClient(cfg.CitationAllowPrivateMetadata, timeout),
		limiter:       ratelimit.New(),
		cache:         make(map[string]cacheEntry),
		cacheTTL:      defaultCacheTTL,
		arxivInterval: defaultArxivInterval,
	}
}

// Resolve 解析标识并返回唯一一条规范条目；任何失败都返回明确错误。
func (s *Service) Resolve(ctx context.Context, userID, raw string) (*Result, error) {
	if !s.limiter.Allow("citations:"+userID, s.perMinute) {
		return nil, errTooManyLookups
	}
	id, err := ParseIdentifier(raw)
	if err != nil {
		return nil, err
	}
	key := id.CacheKey()
	if cached := s.cacheGet(key); cached != nil {
		return cached, nil
	}

	var result *Result
	switch id.Kind {
	case "doi":
		result, err = s.resolveDOI(ctx, id.Value)
	default:
		result, err = s.resolvearXiv(ctx, id.Value)
	}
	if err != nil {
		return nil, err
	}
	result.Kind = id.Kind
	result.Value = id.Value
	if result.Warnings == nil {
		result.Warnings = []string{}
	}
	s.cachePut(key, result)
	return result, nil
}

func (s *Service) cacheGet(key string) *Result {
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.cache[key]
	if !ok {
		return nil
	}
	if time.Now().After(entry.expires) {
		delete(s.cache, key)
		return nil
	}
	return entry.result
}

// cachePut 只缓存成功结果；惰性清扫过期项，满额时淘汰最早到期的一项。
func (s *Service) cachePut(key string, result *Result) {
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, entry := range s.cache {
		if now.After(entry.expires) {
			delete(s.cache, k)
		}
	}
	if len(s.cache) >= maxCacheEntries {
		oldestKey := ""
		var oldest time.Time
		for k, entry := range s.cache {
			if oldestKey == "" || entry.expires.Before(oldest) {
				oldestKey, oldest = k, entry.expires
			}
		}
		delete(s.cache, oldestKey)
	}
	s.cache[key] = cacheEntry{result: result, expires: now.Add(s.cacheTTL)}
}

func newMetadataClient(allowPrivate bool, timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			DialContext:           (&net.Dialer{Timeout: 5 * time.Second, Control: netguard.Control(allowPrivate)}).DialContext,
			TLSHandshakeTimeout:   5 * time.Second,
			ResponseHeaderTimeout: timeout,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > 2 {
				return errors.New("too many redirects")
			}
			if req.URL.Scheme == "https" || (allowPrivate && req.URL.Scheme == "http") {
				return nil
			}
			return errors.New("redirect must use https")
		},
	}
}

// fetch 统一处理状态码映射与响应大小上限。
func (s *Service) fetch(ctx context.Context, rawURL string, header http.Header) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, errMetadataUnavailable
	}
	for k, values := range header {
		for _, v := range values {
			req.Header.Add(k, v)
		}
	}
	resp, err := s.client.Do(req)
	if err != nil {
		// 只记录主机与错误类型，便于定位出站故障；不记录用户输入。
		slog.Warn("citations: upstream request failed", "host", req.URL.Host, "err", err)
		return nil, errMetadataUnavailable
	}
	defer func() { _ = resp.Body.Close() }()

	switch {
	case resp.StatusCode == http.StatusNotFound:
		return nil, errCitationNotFound
	case resp.StatusCode == http.StatusTooManyRequests:
		return nil, errTooManyLookups
	case resp.StatusCode < 200 || resp.StatusCode >= 300:
		slog.Warn("citations: upstream returned non-2xx", "host", req.URL.Host, "status", resp.StatusCode)
		return nil, errMetadataUnavailable
	}
	if resp.ContentLength > maxMetadataBytes {
		return nil, errMetadataUnavailable
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxMetadataBytes+1))
	if err != nil || len(body) > maxMetadataBytes {
		return nil, errMetadataUnavailable
	}
	return body, nil
}

func userAgent(contact string) string {
	if contact == "" {
		return "PaperSage/1.0"
	}
	return "PaperSage/1.0 (mailto:" + contact + ")"
}
