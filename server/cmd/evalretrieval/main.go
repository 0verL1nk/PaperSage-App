// Command evalretrieval 跑离线检索评测：读公开 JSONL 固定集，输出
// structured-prefix vs plain 的 HitRate@K / MRR 对比 JSON。用确定性词袋嵌入器，
// 不依赖模型，同一数据集两次运行结果完全一致（报告里的 embedder 字段写明
// 用的就是它，免得读者把这里的数字当成真模型嵌入的结果）。
//
//	go run ./cmd/evalretrieval \
//	  -dataset ./internal/evalretrieval/testdata/public-metadata.jsonl -k 5
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"github.com/0verL1nk/GraduateProject/server/internal/evalretrieval"
	"github.com/0verL1nk/GraduateProject/server/internal/testutil/ragfake"
)

func main() {
	dataset := flag.String("dataset", "", "JSONL 评测集路径（document / query 混合行）")
	k := flag.Int("k", 5, "召回截断 K")
	flag.Parse()
	if *dataset == "" {
		fmt.Fprintln(os.Stderr, "evalretrieval: 必须指定 -dataset")
		flag.Usage()
		os.Exit(2)
	}

	docs, queries, err := load(*dataset)
	if err != nil {
		fmt.Fprintf(os.Stderr, "evalretrieval: %v\n", err)
		os.Exit(1)
	}
	// 嵌入器显式在这里指定，不藏在评测包里：离线对比要的是可复现，
	// 所以固定用确定性词袋（无模型）。检索降级的唯一构造点在
	// bootstrap.defaultEmbedder，这里复用 testutil 的确定性嵌入器，不自己造。
	report, err := evalretrieval.Run(docs, queries, *k, ragfake.New(0))
	if err != nil {
		fmt.Fprintf(os.Stderr, "evalretrieval: %v\n", err)
		os.Exit(1)
	}

	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(report); err != nil {
		fmt.Fprintf(os.Stderr, "evalretrieval: 输出 JSON 失败: %v\n", err)
		os.Exit(1)
	}
}

func load(path string) ([]evalretrieval.Document, []evalretrieval.Query, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, nil, fmt.Errorf("打开数据集: %w", err)
	}
	defer func() { _ = file.Close() }()
	docs, queries, err := evalretrieval.ParseJSONL(file)
	if err != nil {
		return nil, nil, fmt.Errorf("%s: %w", path, err)
	}
	if len(docs) == 0 {
		return nil, nil, fmt.Errorf("%s: 数据集里没有 document 行", path)
	}
	if len(queries) == 0 {
		return nil, nil, fmt.Errorf("%s: 数据集里没有 query 行", path)
	}
	return docs, queries, nil
}
