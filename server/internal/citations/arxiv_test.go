package citations

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func arxivServer(t *testing.T, body string) http.HandlerFunc {
	t.Helper()
	return func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "2301.12345", r.URL.Query().Get("id_list"))
		bodyHandler("application/atom+xml", body)(w, r)
	}
}

func TestResolveArxivNewStyle(t *testing.T) {
	server := newFixtureServer(t, arxivServer(t, testArxivNew))
	service := newTestService(t, server.URL)

	result, err := service.Resolve(context.Background(), "user-1", "arXiv:2301.12345v2")
	require.NoError(t, err)

	assert.Equal(t, "arxiv", result.Kind)
	assert.Equal(t, "2301.12345", result.Value)
	assert.Equal(t, "misc", result.Entry.Type)
	assert.Equal(t, []string{}, result.Warnings)
	assert.Equal(t, map[string]string{
		"author":        "Alice Smith and Bob Jones",
		"title":         "Neural Methods for Citation Extraction",
		"year":          "2023",
		"doi":           "10.1000/arxiv.42",
		"url":           "https://arxiv.org/abs/2301.12345",
		"eprint":        "2301.12345",
		"archivePrefix": "arXiv",
		"primaryClass":  "cs.CL",
	}, result.Entry.Fields)

	wantBibTeX := "@misc{smith2023neural,\n" +
		"  author = {Alice Smith and Bob Jones},\n" +
		"  title = {Neural Methods for Citation Extraction},\n" +
		"  year = {2023},\n" +
		"  doi = {10.1000/arxiv.42},\n" +
		"  url = {https://arxiv.org/abs/2301.12345},\n" +
		"  eprint = {2301.12345},\n" +
		"  archivePrefix = {arXiv},\n" +
		"  primaryClass = {cs.CL}\n" +
		"}\n"
	assert.Equal(t, wantBibTeX, result.Entry.BibTeX)
}

func TestResolveArxivOldStyle(t *testing.T) {
	server := newFixtureServer(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "hep-th/9901001", r.URL.Query().Get("id_list"))
		bodyHandler("application/atom+xml", testArxivOld)(w, r)
	})
	service := newTestService(t, server.URL)

	result, err := service.Resolve(context.Background(), "user-1", "hep-th/9901001v1")
	require.NoError(t, err)
	assert.Equal(t, "arxiv", result.Kind)
	assert.Equal(t, "hep-th/9901001", result.Value)
	assert.Equal(t, "witten1999strings", result.Entry.Key)
	assert.Equal(t, "hep-th/9901001", result.Entry.Fields["eprint"])
	assert.Equal(t, "https://arxiv.org/abs/hep-th/9901001", result.Entry.Fields["url"])
	assert.Equal(t, "hep-th", result.Entry.Fields["primaryClass"])
	assert.Equal(t, "1999", result.Entry.Fields["year"])
}

func TestResolveArxivEmptyFeedIsNotFound(t *testing.T) {
	server := newFixtureServer(t, bodyHandler("application/atom+xml", `<feed xmlns="http://www.w3.org/2005/Atom"></feed>`))
	service := newTestService(t, server.URL)

	_, err := service.Resolve(context.Background(), "user-1", "2301.12345")
	requireAPIError(t, err, 404, "Citation not found")
}

func TestResolveArxivMissingTitleOrAuthorIsNotFound(t *testing.T) {
	for _, body := range []string{
		`<feed xmlns="http://www.w3.org/2005/Atom"><entry><title> </title><author><name>A Smith</name></author><published>2023-01-15T00:00:00Z</published></entry></feed>`,
		`<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>A Title</title><published>2023-01-15T00:00:00Z</published></entry></feed>`,
	} {
		server := newFixtureServer(t, bodyHandler("application/atom+xml", body))
		service := newTestService(t, server.URL)
		_, err := service.Resolve(context.Background(), "user-1", "2301.12345")
		requireAPIError(t, err, 404, "Citation not found")
	}
}

func TestResolveArxivInvalidXMLIsUnavailable(t *testing.T) {
	server := newFixtureServer(t, bodyHandler("application/atom+xml", `<feed><entry>`))
	service := newTestService(t, server.URL)

	_, err := service.Resolve(context.Background(), "user-1", "2301.12345")
	requireAPIError(t, err, 424, "Citation metadata unavailable")
}

const testArxivAbsHTML = `<!DOCTYPE html><html><head>
<meta name="citation_title" content="Chemotactic motility-induced phase separation">
<meta name="citation_author" content="Zhao, Hongbo">
<meta name="citation_author" content="Datta, Sujit S.">
<meta name="citation_date" content="2023/01/29">
<meta name="citation_doi" content="10.1103/PhysRevLett.131.118301">
</head><body>
<td class="tablecell subjects"><span class="primary-subject">Biological Physics (physics.bio-ph)</span></td>
</body></html>`

func TestResolveArxivFallsBackToAbstractPage(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/query", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	})
	mux.HandleFunc("/abs/2301.12345", bodyHandler("text/html", testArxivAbsHTML))
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	service := newTestService(t, server.URL)

	result, err := service.Resolve(context.Background(), "user-1", "2301.12345")
	require.NoError(t, err)
	assert.Equal(t, "arxiv", result.Kind)
	assert.Equal(t, map[string]string{
		"author":        "Zhao, Hongbo and Datta, Sujit S.",
		"title":         "Chemotactic motility-induced phase separation",
		"year":          "2023",
		"doi":           "10.1103/PhysRevLett.131.118301",
		"url":           "https://arxiv.org/abs/2301.12345",
		"eprint":        "2301.12345",
		"archivePrefix": "arXiv",
		"primaryClass":  "physics.bio-ph",
	}, result.Entry.Fields)
}

func TestResolveArxivBothUpstreamsFailIsUnavailable(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/query", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	})
	mux.HandleFunc("/abs/2301.12345", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	service := newTestService(t, server.URL)

	_, err := service.Resolve(context.Background(), "user-1", "2301.12345")
	requireAPIError(t, err, 424, "Citation metadata unavailable")
}

func TestResolveArxivAbsRetriesOnceOnTransientFailure(t *testing.T) {
	var absCalls int32
	mux := http.NewServeMux()
	mux.HandleFunc("/api/query", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	})
	mux.HandleFunc("/abs/2301.12345", func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&absCalls, 1) == 1 {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		bodyHandler("text/html", testArxivAbsHTML)(w, r)
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	service := newTestService(t, server.URL)

	result, err := service.Resolve(context.Background(), "user-1", "2301.12345")
	require.NoError(t, err)
	assert.Equal(t, "Chemotactic motility-induced phase separation", result.Entry.Fields["title"])
	assert.Equal(t, int32(2), atomic.LoadInt32(&absCalls))
}
