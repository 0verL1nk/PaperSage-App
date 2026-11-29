package citations

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func testResolver(t *testing.T, handler http.HandlerFunc) (*HTTPResolver, *int32) {
	t.Helper()
	var hits int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	resolver, err := NewHTTPResolver(ResolverConfig{
		CrossrefBase: server.URL,
		ArxivBase:    server.URL,
		Timeout:      2 * time.Second,
		AllowPrivate: true,
	})
	require.NoError(t, err)
	resolver.arxivMinInterval = 0
	return resolver, &hits
}

const crossrefFixture = `{
  "message": {
    "DOI": "10.1000/xyz",
    "title": ["A <i>Large</i> Study of Things"],
    "author": [
      {"family": "Zhang", "given": "San"},
      {"name": "The Consortium"}
    ],
    "container-title": ["Journal of Things"],
    "volume": "12",
    "issue": "3",
    "page": "100-110",
    "publisher": "Things Press",
    "type": "journal-article",
    "URL": "https://doi.org/10.1000/xyz",
    "issued": {"date-parts": [[2023, 5]]}
  }
}`

func TestResolveCrossrefMetadata(t *testing.T) {
	resolver, _ := testResolver(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Contains(t, r.URL.Path, "10.1000")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(crossrefFixture))
	})
	meta, err := resolver.Resolve(context.Background(), Identifier{Kind: IdentifierDOI, Value: "10.1000/xyz"})
	require.NoError(t, err)
	assert.Equal(t, "crossref", meta.Source)
	assert.Equal(t, "A Large Study of Things", meta.Title)
	assert.Equal(t, []string{"Zhang, San", "The Consortium"}, meta.Authors)
	assert.Equal(t, "2023", meta.Year)
	assert.Equal(t, "Journal of Things", meta.Venue)
	assert.Equal(t, "article", meta.EntryType)
	assert.Equal(t, "10.1000/xyz", meta.DOI)

	entry := meta.ToEntry("zhang2023large")
	assert.Equal(t, "article", entry.Type)
	title, _ := entry.Field("title")
	assert.Equal(t, "A Large Study of Things", title)
}

const arxivFixture = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <totalResults xmlns="http://a9.com/-/spec/opensearch/1.1/">1</totalResults>
  <entry>
    <id>http://arxiv.org/abs/2301.12345v2</id>
    <title>A  Quantum
      Study</title>
    <author><name>San Zhang</name></author>
    <author><name>Si Li</name></author>
    <published>2023-01-30T00:00:00Z</published>
    <arxiv:doi>10.1000/xyz</arxiv:doi>
    <arxiv:primary_category term="quant-ph"/>
  </entry>
</feed>`

func TestResolveArxivMetadata(t *testing.T) {
	resolver, _ := testResolver(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "2301.12345v2", r.URL.Query().Get("id_list"))
		w.Header().Set("Content-Type", "application/atom+xml")
		_, _ = w.Write([]byte(arxivFixture))
	})
	meta, err := resolver.Resolve(context.Background(), Identifier{Kind: IdentifierArxiv, Value: "2301.12345v2"})
	require.NoError(t, err)
	assert.Equal(t, "arxiv", meta.Source)
	assert.Equal(t, "A Quantum Study", meta.Title)
	assert.Equal(t, []string{"Zhang, San", "Li, Si"}, meta.Authors)
	assert.Equal(t, "2023", meta.Year)
	assert.Equal(t, "2301.12345", meta.ArxivID)
	assert.Equal(t, "quant-ph", meta.PrimaryClass)
	assert.Equal(t, "10.1000/xyz", meta.DOI)
	assert.Equal(t, "misc", meta.EntryType)

	entry := meta.ToEntry("zhang2023quantum")
	eprint, _ := entry.Field("eprint")
	assert.Equal(t, "2301.12345", eprint)
	prefix, _ := entry.Field("archiveprefix")
	assert.Equal(t, "arXiv", prefix)
}

func TestResolveMapsNotFoundAndUpstreamFailures(t *testing.T) {
	notFound, _ := testResolver(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	})
	_, err := notFound.Resolve(context.Background(), Identifier{Kind: IdentifierDOI, Value: "10.1000/missing"})
	assert.ErrorIs(t, err, ErrMetadataNotFound)

	broken, _ := testResolver(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	})
	_, err = broken.Resolve(context.Background(), Identifier{Kind: IdentifierDOI, Value: "10.1000/boom"})
	assert.ErrorIs(t, err, ErrMetadataUnavailable)
}

func TestResolveUsesCacheForPreviewThenImport(t *testing.T) {
	resolver, hits := testResolver(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(crossrefFixture))
	})
	id := Identifier{Kind: IdentifierDOI, Value: "10.1000/xyz"}
	_, err := resolver.Resolve(context.Background(), id)
	require.NoError(t, err)
	_, err = resolver.Resolve(context.Background(), id)
	require.NoError(t, err)
	assert.Equal(t, int32(1), atomic.LoadInt32(hits))
}

func TestNewHTTPResolverRejectsInsecureBaseWithoutPrivateOptIn(t *testing.T) {
	_, err := NewHTTPResolver(ResolverConfig{
		CrossrefBase: "http://api.crossref.org",
		ArxivBase:    "https://export.arxiv.org",
	})
	require.Error(t, err)

	_, err = NewHTTPResolver(ResolverConfig{
		CrossrefBase: "https://user:pass@api.crossref.org",
		ArxivBase:    "https://export.arxiv.org",
	})
	require.Error(t, err)
}

func TestParseIdentifier(t *testing.T) {
	cases := []struct {
		raw  string
		kind IdentifierKind
		want string
		ok   bool
	}{
		{"10.1000/xyz", IdentifierDOI, "10.1000/xyz", true},
		{"https://doi.org/10.1000/xyz", IdentifierDOI, "10.1000/xyz", true},
		{"doi:10.1000/xyz", IdentifierDOI, "10.1000/xyz", true},
		{"2301.12345", IdentifierArxiv, "2301.12345", true},
		{"arXiv:2301.12345v2", IdentifierArxiv, "2301.12345v2", true},
		{"https://arxiv.org/abs/hep-th/9901001.pdf", IdentifierArxiv, "hep-th/9901001", true},
		{"https://example.com/evil", "", "", false},
		{"not-an-id", "", "", false},
		{"", "", "", false},
	}
	for _, tc := range cases {
		id, err := ParseIdentifier(tc.raw)
		if !tc.ok {
			assert.ErrorIs(t, err, ErrInvalidIdentifier, tc.raw)
			continue
		}
		require.NoError(t, err, tc.raw)
		assert.Equal(t, tc.kind, id.Kind, tc.raw)
		assert.Equal(t, tc.want, id.Value, tc.raw)
	}
}

func TestIdentifierCacheKeyDropsArxivVersion(t *testing.T) {
	assert.Equal(t, "arxiv:2301.12345", Identifier{Kind: IdentifierArxiv, Value: "2301.12345v3"}.CacheKey())
	assert.Equal(t, "doi:10.1000/xyz", Identifier{Kind: IdentifierDOI, Value: "10.1000/XYZ"}.CacheKey())
}
