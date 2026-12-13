package evalretrieval

import (
	"os"
	"strings"
	"testing"

	"github.com/0verL1nk/GraduateProject/server/internal/rag"
	"github.com/0verL1nk/GraduateProject/server/internal/testutil/ragfake"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// testEmbedder 是确定性词袋嵌入器：评测结论不该随模型漂移，测试注入它而不是
// 让本包自己造嵌入器（检索降级的构造点只允许 bootstrap 一处）。
func testEmbedder() rag.Embedder { return ragfake.New(0) }

// loadFixture 读固定集：CLI 用的就是同一个文件，测试跑通即证明数据集可用。
func loadFixture(t *testing.T) ([]Document, []Query) {
	t.Helper()
	file, err := os.Open("testdata/public-metadata.jsonl")
	require.NoError(t, err)
	defer func() { _ = file.Close() }()
	docs, queries, err := ParseJSONL(file)
	require.NoError(t, err)
	return docs, queries
}

func TestParseJSONLFixture(t *testing.T) {
	docs, queries := loadFixture(t)

	require.Len(t, docs, 8)
	require.Len(t, queries, 6)

	assert.Equal(t, "d1", docs[0].ID)
	assert.Equal(t, "vaswani2017attention", docs[0].BibRef)
	assert.Equal(t, "Attention Is All You Need", docs[0].Title)
	require.Len(t, docs[0].Authors, 1)
	assert.Equal(t, "Vaswani", docs[0].Authors[0].Family)
	require.NotNil(t, docs[0].Year)
	assert.Equal(t, 2017, *docs[0].Year)
	assert.NotEmpty(t, docs[0].Text)

	assert.Equal(t, "q1", queries[0].ID)
	assert.Equal(t, []string{"d1"}, queries[0].Relevant)
}

func TestParseJSONLRejectsBadInput(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
	}{
		{name: "未知 type", in: `{"type":"note","id":"x"}`, want: "未知 type"},
		{name: "document 缺 id", in: `{"type":"document","title":"t"}`, want: "document 缺少 id"},
		{name: "query 缺 id", in: `{"type":"query","text":"t"}`, want: "query 缺少 id"},
		{name: "非法 JSON", in: `{"type":`, want: "第 1 行"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, _, err := ParseJSONL(strings.NewReader(tc.in))
			require.Error(t, err)
			assert.Contains(t, err.Error(), tc.want)
		})
	}
}

func TestParseJSONLSkipsBlankLines(t *testing.T) {
	docs, queries, err := ParseJSONL(strings.NewReader("\n" + `{"type":"document","id":"d1","text":"正文"}` + "\n\n"))
	require.NoError(t, err)
	assert.Len(t, docs, 1)
	assert.Empty(t, queries)
}

func TestRunErrorsOnUnknownRelevant(t *testing.T) {
	_, err := Run(
		[]Document{{ID: "d1", Text: "正文"}},
		[]Query{{ID: "q1", Text: "查询", Relevant: []string{"d404"}}},
		5,
		testEmbedder(),
	)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "d404")
}

func TestRunRequiresEmbedder(t *testing.T) {
	_, err := Run([]Document{{ID: "d1", Text: "正文"}}, []Query{{ID: "q1", Text: "查询", Relevant: []string{"d1"}}}, 5, nil)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "嵌入器")
}

// 结构化前缀把元数据带进索引文本，正文里没有这些词时 plain 召回不到。
// 断言的是方向（前缀更好）而不是拟合出来的具体分数，改数据集不会假失败。
func TestRunStructuredPrefixImprovesRecall(t *testing.T) {
	docs, queries := loadFixture(t)

	report, err := Run(docs, queries, 5, testEmbedder())
	require.NoError(t, err)

	assert.Equal(t, 5, report.K)
	assert.Equal(t, "hash", report.Embedder, "报告要写明本次评测用的嵌入器，避免读者误以为是真模型嵌入")
	assert.Equal(t, 8, report.Documents)
	assert.Equal(t, 8, report.Chunks)
	assert.Equal(t, 6, report.Plain.Queries)
	assert.Equal(t, 6, report.StructuredPrefix.Queries)

	assert.Equal(t, float64(1), report.StructuredPrefix.HitRateAtK)
	assert.Equal(t, float64(1), report.StructuredPrefix.MRR)
	assert.Less(t, report.Plain.HitRateAtK, report.StructuredPrefix.HitRateAtK)
	assert.Less(t, report.Plain.MRR, report.StructuredPrefix.MRR)
}

func TestRunIsReproducible(t *testing.T) {
	docs, queries := loadFixture(t)

	first, err := Run(docs, queries, 5, testEmbedder())
	require.NoError(t, err)
	second, err := Run(docs, queries, 5, testEmbedder())
	require.NoError(t, err)

	assert.Equal(t, first, second)
}

func TestRunSkipsQueriesWithoutRelevant(t *testing.T) {
	report, err := Run(
		[]Document{{ID: "d1", Text: "正文"}},
		[]Query{{ID: "q1", Text: "查询"}},
		5,
		testEmbedder(),
	)
	require.NoError(t, err)
	assert.Equal(t, 0, report.Plain.Queries)
	assert.Equal(t, 0, report.StructuredPrefix.Queries)
}

func TestRankDocsDedupesByDocument(t *testing.T) {
	// 同一文档两块都命中最相似的维度，rank 里只能出现一次。
	chunks := []chunkRef{{docID: "d1"}, {docID: "d2"}, {docID: "d1"}}
	vecs := [][]float32{{1, 0}, {0, 1}, {1, 0}}
	query := []float32{1, 0}

	assert.Equal(t, []string{"d1", "d2"}, rankDocs(vecs, chunks, query, 5))
	// k 截断在去重之后生效：k=1 只留第一篇。
	assert.Equal(t, []string{"d1"}, rankDocs(vecs, chunks, query, 1))
}

func TestCosine(t *testing.T) {
	assert.InDelta(t, 1, cosine([]float32{1, 2, 3}, []float32{1, 2, 3}), 1e-9)
	assert.InDelta(t, 0, cosine([]float32{1, 0}, []float32{0, 1}), 1e-9)
	assert.InDelta(t, 0, cosine([]float32{0, 0}, []float32{1, 1}), 1e-9)
	assert.InDelta(t, 0, cosine([]float32{1, 1}, []float32{1, 1, 1}), 1e-9)
}
