package citations

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/0verL1nk/GraduateProject/server/internal/config"
)

const testCrossrefWork = `{
  "status": "ok",
  "message": {
    "type": "journal-article",
    "title": ["A Large Study of Things"],
    "container-title": ["Journal of Testing"],
    "author": [
      {"family": "Zhang", "given": "San"},
      {"family": "Li", "given": "Si"}
    ],
    "issued": {"date-parts": [[2023, 5, 1]]},
    "volume": "12",
    "issue": "3",
    "page": "1-10",
    "publisher": "Test Press",
    "DOI": "10.1000/xyz123",
    "URL": "https://doi.org/10.1000/xyz123"
  }
}`

const testArxivNew = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2301.12345v1</id>
    <title>Neural   Methods for
      Citation Extraction</title>
    <published>2023-01-15T00:00:00Z</published>
    <author><name>Alice Smith</name></author>
    <author><name>Bob Jones</name></author>
    <arxiv:doi xmlns:arxiv="http://arxiv.org/schemas/atom">10.1000/arxiv.42</arxiv:doi>
    <arxiv:primary_category xmlns:arxiv="http://arxiv.org/schemas/atom" term="cs.CL"/>
  </entry>
</feed>`

const testArxivOld = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/hep-th/9901001v1</id>
    <title>Strings, Branes and the Quest for Unified Physics</title>
    <published>1999-01-01T00:00:00Z</published>
    <author><name>Edward Witten</name></author>
    <arxiv:primary_category xmlns:arxiv="http://arxiv.org/schemas/atom" term="hep-th"/>
  </entry>
</feed>`

func newFixtureServer(t *testing.T, handler http.HandlerFunc) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return server
}

func bodyHandler(contentType, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", contentType)
		_, _ = io.WriteString(w, body)
	}
}

// newTestService 直接构造服务（不经过 config.Load），并关闭 arXiv 间隔。
func newTestService(t *testing.T, base string, mutate ...func(*config.Settings)) *Service {
	t.Helper()
	cfg := &config.Settings{
		CrossrefAPIBase:              base,
		ArxivAPIBase:                 base,
		ArxivAbsBase:                 base,
		CitationMetadataTimeout:      2 * time.Second,
		CitationAllowPrivateMetadata: true,
		CitationResolvePerMinute:     100,
	}
	for _, apply := range mutate {
		apply(cfg)
	}
	service := NewService(cfg)
	service.arxivInterval = 0
	return service
}
