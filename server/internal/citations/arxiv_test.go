package citations

import (
	"context"
	"net/http"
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
	requireAPIError(t, err, 502, "Citation metadata unavailable")
}
