package citations

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/config"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
)

func requireAPIError(t *testing.T, err error, code int, info string) {
	t.Helper()
	var apiErr *httpapi.APIError
	require.ErrorAs(t, err, &apiErr)
	assert.Equal(t, code, apiErr.Code)
	assert.Equal(t, info, apiErr.Info)
}

func TestResolveUpstreamErrors(t *testing.T) {
	tests := []struct {
		name     string
		handler  http.HandlerFunc
		timeout  time.Duration
		wantCode int
		wantInfo string
	}{
		{
			name:     "not found",
			handler:  http.NotFound,
			wantCode: 404,
			wantInfo: "Citation not found",
		},
		{
			name:     "upstream rate limited",
			handler:  func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTooManyRequests) },
			wantCode: 429,
			wantInfo: "Too many citation lookups",
		},
		{
			name:     "server error",
			handler:  func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusInternalServerError) },
			wantCode: 424,
			wantInfo: "Citation metadata unavailable",
		},
		{
			name:     "invalid json",
			handler:  bodyHandler("application/json", `{"message":`),
			wantCode: 424,
			wantInfo: "Citation metadata unavailable",
		},
		{
			name: "timeout",
			handler: func(_ http.ResponseWriter, r *http.Request) {
				<-r.Context().Done()
			},
			timeout:  20 * time.Millisecond,
			wantCode: 424,
			wantInfo: "Citation metadata unavailable",
		},
		{
			name: "oversize response",
			handler: func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Length", fmt.Sprint(3<<20))
			},
			wantCode: 424,
			wantInfo: "Citation metadata unavailable",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			server := newFixtureServer(t, tc.handler)
			service := newTestService(t, server.URL, func(cfg *config.Settings) {
				if tc.timeout > 0 {
					cfg.CitationMetadataTimeout = tc.timeout
				}
			})
			_, err := service.Resolve(context.Background(), "user-1", "10.1000/xyz123")
			requireAPIError(t, err, tc.wantCode, tc.wantInfo)
		})
	}
}

func TestResolveRateLimitPerUser(t *testing.T) {
	var hits atomic.Int32
	server := newFixtureServer(t, func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		bodyHandler("application/json", testCrossrefWork)(w, r)
	})
	service := newTestService(t, server.URL, func(cfg *config.Settings) {
		cfg.CitationResolvePerMinute = 2
	})

	ctx := context.Background()
	_, err := service.Resolve(ctx, "user-1", "10.1000/xyz123")
	require.NoError(t, err)
	_, err = service.Resolve(ctx, "user-1", "10.1000/xyz123")
	require.NoError(t, err)

	_, err = service.Resolve(ctx, "user-1", "10.1000/xyz123")
	requireAPIError(t, err, 429, "Too many citation lookups")
	assert.EqualValues(t, 1, hits.Load(), "cached second request must not reach upstream")

	// 其他用户有自己的额度。
	_, err = service.Resolve(ctx, "user-2", "10.1000/xyz123")
	require.NoError(t, err)
}

func TestResolveCacheHit(t *testing.T) {
	var crossrefHits, arxivHits atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("/works/", func(w http.ResponseWriter, r *http.Request) {
		crossrefHits.Add(1)
		bodyHandler("application/json", testCrossrefWork)(w, r)
	})
	mux.HandleFunc("/api/query", func(w http.ResponseWriter, r *http.Request) {
		arxivHits.Add(1)
		bodyHandler("application/atom+xml", testArxivNew)(w, r)
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	service := newTestService(t, server.URL)

	ctx := context.Background()
	_, err := service.Resolve(ctx, "user-1", "10.1000/xyz123")
	require.NoError(t, err)
	_, err = service.Resolve(ctx, "user-1", "doi:10.1000/XYZ123")
	require.NoError(t, err)

	_, err = service.Resolve(ctx, "user-1", "2301.12345")
	require.NoError(t, err)
	_, err = service.Resolve(ctx, "user-1", "2301.12345v5")
	require.NoError(t, err)

	assert.EqualValues(t, 1, crossrefHits.Load())
	assert.EqualValues(t, 1, arxivHits.Load())
}

func TestResolveCacheExpiry(t *testing.T) {
	var hits atomic.Int32
	server := newFixtureServer(t, func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		bodyHandler("application/json", testCrossrefWork)(w, r)
	})
	service := newTestService(t, server.URL)
	service.cacheTTL = time.Nanosecond

	ctx := context.Background()
	_, err := service.Resolve(ctx, "user-1", "10.1000/xyz123")
	require.NoError(t, err)
	time.Sleep(time.Millisecond)
	_, err = service.Resolve(ctx, "user-1", "10.1000/xyz123")
	require.NoError(t, err)
	assert.EqualValues(t, 2, hits.Load())
}

func TestCacheEvictionKeepsBound(t *testing.T) {
	service := NewService(&config.Settings{})
	for i := 0; i < maxCacheEntries+44; i++ {
		service.cachePut(fmt.Sprintf("doi:key-%d", i), &Result{})
	}
	assert.Len(t, service.cache, maxCacheEntries)
}

func TestMetadataClientRedirectPolicy(t *testing.T) {
	httpsReq := httptest.NewRequest(http.MethodGet, "https://example.com/x", nil)
	httpReq := httptest.NewRequest(http.MethodGet, "http://example.com/x", nil)

	strict := newMetadataClient(false, time.Second)
	assert.NoError(t, strict.CheckRedirect(httpsReq, nil))
	assert.Error(t, strict.CheckRedirect(httpReq, nil))
	assert.Error(t, strict.CheckRedirect(httpsReq, []*http.Request{httpsReq, httpsReq, httpsReq}))

	local := newMetadataClient(true, time.Second)
	assert.NoError(t, local.CheckRedirect(httpsReq, nil))
	assert.NoError(t, local.CheckRedirect(httpReq, nil))
}

func TestCrossrefContactEmail(t *testing.T) {
	captured := make(chan [2]string, 1)
	server := newFixtureServer(t, func(w http.ResponseWriter, r *http.Request) {
		captured <- [2]string{r.Header.Get("User-Agent"), r.URL.Query().Get("mailto")}
		bodyHandler("application/json", testCrossrefWork)(w, r)
	})
	service := newTestService(t, server.URL, func(cfg *config.Settings) {
		cfg.CitationContactEmail = "research@example.com"
	})

	_, err := service.Resolve(context.Background(), "user-1", "10.1000/xyz123")
	require.NoError(t, err)
	got := <-captured
	assert.Equal(t, "PaperSage/1.0 (mailto:research@example.com)", got[0])
	assert.Equal(t, "research@example.com", got[1])
}

func TestResolveSSRFBlockedByNetguard(t *testing.T) {
	server := newFixtureServer(t, bodyHandler("application/json", testCrossrefWork))
	service := newTestService(t, server.URL, func(cfg *config.Settings) {
		cfg.CitationAllowPrivateMetadata = false
	})

	_, err := service.Resolve(context.Background(), "user-1", "10.1000/xyz123")
	requireAPIError(t, err, 424, "Citation metadata unavailable")
}
