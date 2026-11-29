// fakecitation — 本地开发/E2E 用的 Crossref + arXiv 假上游。
// 真实 E2E 不访问公网元数据服务：
//
//	go run ./cmd/fakecitation --addr :9301
//	CROSSREF_API_BASE=http://localhost:9301 ARXIV_API_BASE=http://localhost:9301 \
//	  CITATION_ALLOW_PRIVATE_METADATA=true go run ./cmd/papersage
//
// 已知标识符：DOI 10.1000/xyz；arXiv 2301.12345（任意版本号）。
package main

import (
	"flag"
	"log"
	"net/http"
	"regexp"
	"strings"
)

var arxivVersion = regexp.MustCompile(`v\d+$`)

const crossrefWork = `{
  "message": {
    "DOI": "10.1000/xyz",
    "title": ["A Large Study of Things"],
    "author": [
      {"family": "Zhang", "given": "San"},
      {"family": "Li", "given": "Si"}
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

const arxivFeed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <totalResults xmlns="http://a9.com/-/spec/opensearch/1.1/">1</totalResults>
  <entry>
    <id>http://arxiv.org/abs/2301.12345v1</id>
    <title>A Quantum Study</title>
    <author><name>San Zhang</name></author>
    <author><name>Si Li</name></author>
    <published>2023-01-30T00:00:00Z</published>
    <arxiv:primary_category term="quant-ph"/>
  </entry>
</feed>`

const emptyArxivFeed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <totalResults xmlns="http://a9.com/-/spec/opensearch/1.1/">0</totalResults>
</feed>`

func main() {
	addr := flag.String("addr", ":9301", "listen address")
	flag.Parse()

	mux := http.NewServeMux()
	mux.HandleFunc("/works/", func(w http.ResponseWriter, r *http.Request) {
		doi := strings.TrimPrefix(r.URL.Path, "/works/")
		if !strings.EqualFold(doi, "10.1000/xyz") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(crossrefWork))
	})
	mux.HandleFunc("/api/query", func(w http.ResponseWriter, r *http.Request) {
		id := arxivVersion.ReplaceAllString(r.URL.Query().Get("id_list"), "")
		if strings.TrimSpace(id) != "2301.12345" {
			w.Header().Set("Content-Type", "application/atom+xml")
			_, _ = w.Write([]byte(emptyArxivFeed))
			return
		}
		w.Header().Set("Content-Type", "application/atom+xml")
		_, _ = w.Write([]byte(arxivFeed))
	})

	log.Printf("fakecitation: listening on %s (DOI 10.1000/xyz, arXiv 2301.12345)", *addr)
	log.Fatal(http.ListenAndServe(*addr, mux))
}
