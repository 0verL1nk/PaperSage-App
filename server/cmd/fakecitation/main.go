// fakecitation — 本地/E2E 用 Crossref + arXiv 元数据替身（仅测试与 CI，不进生产路径）。
//
//	go run ./cmd/fakecitation --addr :2599
//
// 后端用 CROSSREF_API_BASE=http://127.0.0.1:2599、ARXIV_API_BASE=同址指向它，
// 并设置 CITATION_ALLOW_PRIVATE_METADATA=true。
package main

import (
	"flag"
	"fmt"
	"log"
	"net/http"
)

func main() {
	addr := flag.String("addr", ":2599", "HTTP listen address")
	flag.Parse()

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprint(w, "ok")
	})
	mux.HandleFunc("/works/", serveCrossref)
	mux.HandleFunc("/api/query", serveArxiv)

	log.Printf("fakecitation: listening on %s", *addr)
	log.Fatal(http.ListenAndServe(*addr, logRequests(mux)))
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		log.Printf("fakecitation: %s %s", r.Method, r.URL.RequestURI())
		next.ServeHTTP(w, r)
	})
}

func serveCrossref(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/works/10.1000/xyz123":
		writeFixture(w, "application/json", crossrefFixture)
	case "/works/10.1000/second":
		writeFixture(w, "application/json", crossrefSecondFixture)
	default:
		http.NotFound(w, r)
	}
}

func serveArxiv(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Query().Get("id_list") {
	case "2301.12345":
		writeFixture(w, "application/atom+xml", arxivNewFixture)
	case "hep-th/9901001":
		writeFixture(w, "application/atom+xml", arxivOldFixture)
	default:
		http.NotFound(w, r)
	}
}

func writeFixture(w http.ResponseWriter, contentType, body string) {
	w.Header().Set("Content-Type", contentType)
	_, _ = fmt.Fprint(w, body)
}

const crossrefFixture = `{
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

const crossrefSecondFixture = `{
  "status": "ok",
  "message": {
    "type": "proceedings-article",
    "title": ["Metadata Pipelines for Academic Writing"],
    "container-title": ["Proceedings of the Testing Conference"],
    "author": [{"family": "Wang", "given": "Wu"}],
    "issued": {"date-parts": [[2021]]},
    "page": "42-51",
    "DOI": "10.1000/second",
    "URL": "https://doi.org/10.1000/second"
  }
}`

const arxivNewFixture = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>arXiv Query Results</title>
  <entry>
    <id>http://arxiv.org/abs/2301.12345v1</id>
    <title>Neural Methods for Citation Extraction</title>
    <published>2023-01-15T00:00:00Z</published>
    <author><name>Alice Smith</name></author>
    <author><name>Bob Jones</name></author>
    <arxiv:primary_category xmlns:arxiv="http://arxiv.org/schemas/atom" term="cs.CL"/>
  </entry>
</feed>`

const arxivOldFixture = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>arXiv Query Results</title>
  <entry>
    <id>http://arxiv.org/abs/hep-th/9901001v1</id>
    <title>Strings, Branes and the Quest for Unified Physics</title>
    <published>1999-01-01T00:00:00Z</published>
    <author><name>Edward Witten</name></author>
    <arxiv:primary_category xmlns:arxiv="http://arxiv.org/schemas/atom" term="hep-th"/>
  </entry>
</feed>`
