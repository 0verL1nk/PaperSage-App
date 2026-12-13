// Package evalretrieval 是离线检索评测：在同一固定集上对比「结构化前缀」
// （structured-prefix）与「plain」两种索引文本的文档级 HitRate@K / MRR，
// 输出 JSON。同一数据集 + 同一嵌入器跑两次结果必然一致。
//
// 为保证评测与线上索引同构，索引文本全部复用生产代码：分块用
// rag.SplitChunks（参数取 rag.ChunkTarget / rag.ChunkOverlap）、索引文本用
// rag.EmbedText、前缀用 references.StructuredPrefix。嵌入器由调用方注入，
// 本包不自己挑嵌入器：离线跑用确定性词袋（无模型，见 cmd/evalretrieval），
// 接真实嵌入服务时结论才带语义质量。评测只回答「前缀有没有把元数据带进
// 检索」，不回答语义质量——语义质量由真模型嵌入回答。
//
// 数据集是 JSONL，每行一个对象，只用公开文献元数据；严禁放入毕业论文、
// 学校材料或任何未公开内容：
//
//	{"type":"document","id":"d1","bibRef":"zhang2023large",
//	 "title":"Large Language Models for Science",
//	 "authors":[{"family":"Zhang","given":"Y"}],"year":2023,"text":"正文……"}
//	{"type":"query","id":"q1","text":"large language models","relevant":["d1"]}
package evalretrieval

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"sort"
	"strings"

	"github.com/0verL1nk/GraduateProject/server/internal/rag"
	"github.com/0verL1nk/GraduateProject/server/internal/references"
)

// Author 复用结构化作者定义，避免出现第二套作者模型。
type Author = references.Author

// Document 是一条被索引的文献：元数据生成结构化前缀，Text 是被分块的正文。
type Document struct {
	ID      string   `json:"id"`
	BibRef  string   `json:"bibRef"`
	Title   string   `json:"title"`
	Authors []Author `json:"authors"`
	Year    *int     `json:"year"`
	Text    string   `json:"text"`
}

// Query 是一条评测查询；Relevant 是应被召回的文档 id 集合。
type Query struct {
	ID       string   `json:"id"`
	Text     string   `json:"text"`
	Relevant []string `json:"relevant"`
}

// Metrics 是一组索引配置的评测结果（文档级）。
type Metrics struct {
	Queries    int     `json:"queries"`
	HitRateAtK float64 `json:"hitRateAtK"`
	MRR        float64 `json:"mrr"`
}

// Report 是两种索引配置的对比结果。
type Report struct {
	K                int     `json:"k"`
	Embedder         string  `json:"embedder"`
	Documents        int     `json:"documents"`
	Chunks           int     `json:"chunks"`
	Plain            Metrics `json:"plain"`
	StructuredPrefix Metrics `json:"structuredPrefix"`
}

// ParseJSONL 读混合 document/query 行的数据集。行号进错误信息，便于定位坏行。
func ParseJSONL(r io.Reader) (docs []Document, queries []Query, err error) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	for line := 1; sc.Scan(); line++ {
		raw := strings.TrimSpace(sc.Text())
		if raw == "" {
			continue
		}
		var head struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal([]byte(raw), &head); err != nil {
			return nil, nil, fmt.Errorf("第 %d 行: %w", line, err)
		}
		switch head.Type {
		case "document":
			var doc Document
			if err := json.Unmarshal([]byte(raw), &doc); err != nil {
				return nil, nil, fmt.Errorf("第 %d 行: %w", line, err)
			}
			if doc.ID == "" {
				return nil, nil, fmt.Errorf("第 %d 行: document 缺少 id", line)
			}
			docs = append(docs, doc)
		case "query":
			var q Query
			if err := json.Unmarshal([]byte(raw), &q); err != nil {
				return nil, nil, fmt.Errorf("第 %d 行: %w", line, err)
			}
			if q.ID == "" {
				return nil, nil, fmt.Errorf("第 %d 行: query 缺少 id", line)
			}
			queries = append(queries, q)
		default:
			return nil, nil, fmt.Errorf("第 %d 行: 未知 type %q（只支持 document / query）", line, head.Type)
		}
	}
	if err := sc.Err(); err != nil {
		return nil, nil, err
	}
	return docs, queries, nil
}

// Run 在 docs/queries 上跑 plain 与 structured-prefix 两种索引配置并对比。
// 嵌入器由调用方注入：本包不构造嵌入器，避免成为检索降级的第二个产生点
// （见 internal/architecture/degradation_guard_test.go）。
// 没有 relevant 的查询无法判定命中，不参与统计。
func Run(docs []Document, queries []Query, k int, embedder rag.Embedder) (Report, error) {
	if embedder == nil {
		return Report{}, fmt.Errorf("评测必须注入嵌入器")
	}
	if k <= 0 {
		k = 5
	}
	known := make(map[string]struct{}, len(docs))
	for _, d := range docs {
		known[d.ID] = struct{}{}
	}
	evaluable := make([]Query, 0, len(queries))
	for _, q := range queries {
		if len(q.Relevant) == 0 {
			continue
		}
		for _, id := range q.Relevant {
			if _, ok := known[id]; !ok {
				return Report{}, fmt.Errorf("查询 %s 的 relevant 引用了不存在的文档 %s", q.ID, id)
			}
		}
		evaluable = append(evaluable, q)
	}

	plain := make([]chunkRef, 0)
	structured := make([]chunkRef, 0)
	for _, d := range docs {
		prefix := references.StructuredPrefix(d.BibRef, d.Title, authorsJSON(d.Authors), d.Year)
		for _, c := range rag.SplitChunks(d.Text, rag.ChunkTarget, rag.ChunkOverlap) {
			plain = append(plain, chunkRef{docID: d.ID, text: rag.EmbedText("", c.Content)})
			structured = append(structured, chunkRef{docID: d.ID, text: rag.EmbedText(prefix, c.Content)})
		}
	}

	ctx := context.Background()
	queryTexts := make([]string, len(evaluable))
	for i, q := range evaluable {
		queryTexts[i] = q.Text
	}
	queryVecs, err := embedder.Embed(ctx, queryTexts)
	if err != nil {
		return Report{}, err
	}
	plainMetrics, err := score(ctx, embedder, plain, evaluable, queryVecs, k)
	if err != nil {
		return Report{}, err
	}
	structuredMetrics, err := score(ctx, embedder, structured, evaluable, queryVecs, k)
	if err != nil {
		return Report{}, err
	}
	model, _ := embedder.Describe()
	return Report{
		K:                k,
		Embedder:         model,
		Documents:        len(docs),
		Chunks:           len(plain),
		Plain:            plainMetrics,
		StructuredPrefix: structuredMetrics,
	}, nil
}

// chunkRef 是一次检索要打分的最小单位：块属于哪篇文档、参与索引的文本。
type chunkRef struct {
	docID string
	text  string
}

func score(ctx context.Context, embedder rag.Embedder, chunks []chunkRef, queries []Query, queryVecs [][]float32, k int) (Metrics, error) {
	texts := make([]string, len(chunks))
	for i, c := range chunks {
		texts[i] = c.text
	}
	vecs, err := embedder.Embed(ctx, texts)
	if err != nil {
		return Metrics{}, err
	}
	var m Metrics
	for i, q := range queries {
		m.Queries++
		for rank, docID := range rankDocs(vecs, chunks, queryVecs[i], k) {
			if contains(q.Relevant, docID) {
				m.HitRateAtK++
				m.MRR += 1 / float64(rank+1)
				break
			}
		}
	}
	if m.Queries > 0 {
		m.HitRateAtK /= float64(m.Queries)
		m.MRR /= float64(m.Queries)
	}
	return m, nil
}

// rankDocs 按余弦相似度排序后按文档去重，返回前 k 篇文档 id。
func rankDocs(vecs [][]float32, chunks []chunkRef, query []float32, k int) []string {
	type hit struct {
		docID string
		score float64
	}
	hits := make([]hit, len(chunks))
	for i, c := range chunks {
		hits[i] = hit{docID: c.docID, score: cosine(vecs[i], query)}
	}
	sort.SliceStable(hits, func(a, b int) bool { return hits[a].score > hits[b].score })

	seen := make(map[string]struct{}, k)
	out := make([]string, 0, k)
	for _, h := range hits {
		if _, dup := seen[h.docID]; dup {
			continue
		}
		seen[h.docID] = struct{}{}
		out = append(out, h.docID)
		if len(out) == k {
			break
		}
	}
	return out
}

func cosine(a, b []float32) float64 {
	if len(a) != len(b) {
		return 0
	}
	var dot, na, nb float64
	for i, x := range a {
		fx := float64(x)
		fy := float64(b[i])
		dot += fx * fy
		na += fx * fx
		nb += fy * fy
	}
	if na == 0 || nb == 0 {
		return 0
	}
	return dot / (math.Sqrt(na) * math.Sqrt(nb))
}

func authorsJSON(authors []Author) []byte {
	if len(authors) == 0 {
		return nil
	}
	raw, err := json.Marshal(authors)
	if err != nil {
		return nil
	}
	return raw
}

func contains(list []string, want string) bool {
	for _, v := range list {
		if v == want {
			return true
		}
	}
	return false
}
