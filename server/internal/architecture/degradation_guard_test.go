package architecture

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
)

// 本门禁防复发 HELE-80 红线 1（R1-1 / 债务 D4）：未配置嵌入模型时检索退回
// 确定性哈希嵌入，构建却照常成功，用户侧没有任何降级提示。两条互补的绊线：
//
//  1. 行为：空 AGENT/EMBED/模型目录下 Build 必须成功，且 /health 明确公布
//     retrievalMode=keyword。字段缺省或标成 semantic 都算失败——「构造成功且
//     无任何可观测降级状态」正是要拦的形态。
//  2. 静态：rag.HashEmbedder 只允许在 bootstrap.defaultEmbedder 单点构造；
//     唯一例外是 rag 包自身的 _test.go（词袋算法自测）。其他包的生产代码与
//     测试、internal/testutil 一律报错，防止别处再造一条静默兜底。
//
// 这是绊线，不是证明：经类型别名、接口包装等方式绕过静态规则抓不到，由 review
// 兜底——不要对外宣称绝对安全。

// hashEmbedderFallbackFunc 是生产代码里唯一允许构造 rag.HashEmbedder 的函数。
const hashEmbedderFallbackFunc = "defaultEmbedder"

// TestRetrievalDegradationIsObservable 空嵌入/模型配置时构造成立，但降级状态
// 必须机器可断言：/health 返回 retrievalMode=keyword，界面据此如实告知用户
// 资料检索已降级为关键词匹配。字段缺失（未来忘了接线）同样判红。
func TestRetrievalDegradationIsObservable(t *testing.T) {
	app, _ := buildWiringApp(t)
	server := httptest.NewServer(app.API)
	t.Cleanup(server.Close)

	health := getHealthJSON(t, server.URL)
	assert.Equal(t, "healthy", healthString(t, health, "status"))
	raw, ok := health["retrievalMode"]
	require.True(t, ok, "空 EMBED/模型配置下构造成立却未公布 retrievalMode，用户无从知道检索已降级为关键词匹配")
	assert.Equalf(t, `"`+httpapi.RetrievalKeyword+`"`, string(raw), "降级时必须明确公布 keyword，不能省略或标成 semantic")
}

// TestRetrievalModeUnknownIsNotNormal 防「零值即正常」：没有显式发布检索模式时
// /health 必须保持未知（字段缺省），不得默认成 semantic（也不是 keyword）。
// 前端 getRetrievalMode 对未知返回 null、不展示任何结论；默认值一旦伪装成正常，
// 将来漏接线就再也看不出来。
func TestRetrievalModeUnknownIsNotNormal(t *testing.T) {
	server := httptest.NewServer(httpapi.New(nil))
	t.Cleanup(server.Close)

	health := getHealthJSON(t, server.URL)
	raw, ok := health["retrievalMode"]
	if !ok || string(raw) == `""` {
		return // 未知：可被前端识别为 null，正是期望状态
	}
	require.NotEqualf(t, `"`+httpapi.RetrievalSemantic+`"`, string(raw), "未显式发布检索模式时不得默认成 semantic（把未知伪装成正常）")
	require.NotEqualf(t, `"`+httpapi.RetrievalKeyword+`"`, string(raw), "未显式发布检索模式时不得默认成 keyword（把未知伪装成降级）")
}

func getHealthJSON(t *testing.T, baseURL string) map[string]json.RawMessage {
	t.Helper()
	resp, err := http.Get(baseURL + "/health")
	require.NoError(t, err)
	t.Cleanup(func() { _ = resp.Body.Close() })
	require.Equal(t, http.StatusOK, resp.StatusCode)
	var body map[string]json.RawMessage
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&body))
	return body
}

func healthString(t *testing.T, body map[string]json.RawMessage, key string) string {
	t.Helper()
	raw, ok := body[key]
	require.Truef(t, ok, "/health 缺少 %s 字段", key)
	var s string
	require.NoErrorf(t, json.Unmarshal(raw, &s), "解析 /health.%s 失败", key)
	return s
}

// TestHashEmbedderOnlyInFallbackPoint 扫描 server/ 的全部 .go（含测试），把
// 「再造一条静默哈希兜底」变成提交即拦：只有 bootstrap.defaultEmbedder 与
// rag 包自身的 _test.go 允许构造，其他位置（含其他包测试与 testutil）报错。
func TestHashEmbedderOnlyInFallbackPoint(t *testing.T) {
	root := filepath.Join("..", "..") // server/
	var (
		files    int
		literals int
		problems []string
	)
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			switch entry.Name() {
			case "testdata", "vendor", "node_modules":
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") {
			return nil
		}
		rel, relErr := filepath.Rel(root, path)
		if relErr != nil {
			return relErr
		}
		rel = filepath.ToSlash(rel)
		// 生成码不做风格约束；门禁自身 fixture 写着反例。测试代码同样要扫：
		// 其他包的测试也不许构造，只有 rag 包自身的 _test.go 例外（见下方判定）。
		if strings.HasPrefix(rel, "internal/architecture/") ||
			strings.HasPrefix(rel, "internal/store/query/") {
			return nil
		}
		src, readErr := os.ReadFile(path)
		if readErr != nil {
			return readErr
		}
		// 绝大多数文件不含该串，先按字节预筛再解析，让门禁跑全仓只付 AST 的钱。
		if !bytes.Contains(src, []byte("HashEmbedder")) {
			return nil
		}
		files++
		fileLiterals, fileProblems := checkHashEmbedderLiterals(rel, src)
		literals += fileLiterals
		problems = append(problems, fileProblems...)
		return nil
	})
	require.NoError(t, err)
	// 基线：bootstrap.defaultEmbedder 1 处 + rag 包自身测试 2 处。
	if files < 3 || literals < 3 {
		t.Fatalf("只扫描到 %d 个含 HashEmbedder 的文件、%d 处构造，门禁扫描范围可能已失效（应覆盖 bootstrap.defaultEmbedder 与 rag 包测试）", files, literals)
	}
	if len(problems) > 0 {
		t.Fatalf("检索降级门禁失败：\n%s", strings.Join(problems, "\n"))
	}
}

// checkHashEmbedderLiterals 检查单个文件，返回 HashEmbedder 构造点数量与问题。
func checkHashEmbedderLiterals(filename string, src []byte) (checked int, problems []string) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, filename, src, parser.SkipObjectResolution)
	if err != nil {
		return 0, []string{fmt.Sprintf("%s: 解析失败: %v", filename, err)}
	}
	// 记录每个复合字面量所在的顶层函数；包级变量不在任何函数里。
	enclosing := map[*ast.CompositeLit]string{}
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Body == nil {
			continue
		}
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			if lit, ok := n.(*ast.CompositeLit); ok {
				enclosing[lit] = fn.Name.Name
			}
			return true
		})
	}
	ast.Inspect(file, func(n ast.Node) bool {
		lit, ok := n.(*ast.CompositeLit)
		if !ok || !isHashEmbedderLiteralType(lit.Type) {
			return true
		}
		checked++
		// 仅 rag 包自身的测试可以构造（词袋算法自测）；生产代码不行。
		if file.Name.Name == "rag" && strings.HasSuffix(filename, "_test.go") {
			return true
		}
		if filepath.Base(filename) == "bootstrap.go" && enclosing[lit] == hashEmbedderFallbackFunc {
			return true
		}
		where := "包级变量"
		if name := enclosing[lit]; name != "" {
			where = name + " 函数"
		}
		pos := fset.Position(lit.Pos())
		problems = append(problems, fmt.Sprintf("%s:%d: %s 在 bootstrap.%s 之外构造 rag.HashEmbedder（静默降级兜底）；只允许 bootstrap.%s 与 rag 包自身 _test.go，检索降级只允许单点产生并由 /health 的 retrievalMode 如实公布", pos.Filename, pos.Line, where, hashEmbedderFallbackFunc, hashEmbedderFallbackFunc))
		return true
	})
	return checked, problems
}

func isHashEmbedderLiteralType(expr ast.Expr) bool {
	switch t := expr.(type) {
	case *ast.SelectorExpr:
		ident, ok := t.X.(*ast.Ident)
		return ok && ident.Name == "rag" && t.Sel.Name == "HashEmbedder"
	case *ast.Ident:
		return t.Name == "HashEmbedder"
	}
	return false
}

// TestHashEmbedderGuardFixtures 双向自测：违例必须红，合法写法必须绿。
func TestHashEmbedderGuardFixtures(t *testing.T) {
	cases := []struct {
		name     string
		filename string
		src      string
		want     string // 期望命中的片段；空表示合法样例
	}{
		{
			name:     "bootstrap.defaultEmbedder 是唯一允许的生产构造点",
			filename: "internal/bootstrap/bootstrap.go",
			src:      "package bootstrap\n\nfunc defaultEmbedder() rag.Embedder { return rag.HashEmbedder{} }\n",
		},
		{
			name:     "bootstrap 其他函数再造兜底被抓",
			filename: "internal/bootstrap/bootstrap.go",
			src:      "package bootstrap\n\nfunc silentFallback() rag.Embedder { return rag.HashEmbedder{} }\n",
			want:     "silentFallback 函数",
		},
		{
			name:     "bootstrap 测试也不许构造",
			filename: "internal/bootstrap/bootstrap_test.go",
			src:      "package bootstrap\n\nfunc TestX(t *testing.T) { _ = rag.HashEmbedder{} }\n",
			want:     "internal/bootstrap/bootstrap_test.go:",
		},
		{
			name:     "其他生产包构造被抓",
			filename: "internal/agent/service.go",
			src:      "package agent\n\nfunc fallback() rag.Embedder { return &rag.HashEmbedder{Dim: 8} }\n",
			want:     "internal/agent/service.go:",
		},
		{
			name:     "其他包测试构造被抓",
			filename: "internal/agent/service_test.go",
			src:      "package agent\n\nfunc TestFallback(t *testing.T) { _ = rag.HashEmbedder{} }\n",
			want:     "internal/agent/service_test.go:",
		},
		{
			name:     "testutil 非测试文件构造被抓",
			filename: "internal/testutil/testutil.go",
			src:      "package testutil\n\nfunc helper() rag.Embedder { return rag.HashEmbedder{Dim: 64} }\n",
			want:     "internal/testutil/testutil.go:",
		},
		{
			name:     "包级变量构造也被抓",
			filename: "internal/something/x.go",
			src:      "package something\n\nvar fallback = rag.HashEmbedder{}\n",
			want:     "包级变量",
		},
		{
			name:     "rag 包自身测试允许构造",
			filename: "internal/rag/embed_test.go",
			src:      "package rag\n\nfunc TestHash(t *testing.T) { _ = HashEmbedder{Dim: 8} }\n",
		},
		{
			name:     "rag 包生产代码构造也被抓",
			filename: "internal/rag/embed.go",
			src:      "package rag\n\nfunc newHash() Embedder { return HashEmbedder{} }\n",
			want:     "internal/rag/embed.go:",
		},
		{
			name:     "类型判断不是构造",
			filename: "internal/bootstrap/bootstrap.go",
			src:      "package bootstrap\n\nfunc embedderDegraded(e rag.Embedder) bool {\n\tswitch e.(type) {\n\tcase rag.HashEmbedder, *rag.HashEmbedder:\n\t\treturn true\n\t}\n\treturn false\n}\n",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, problems := checkHashEmbedderLiterals(tc.filename, []byte(tc.src))
			if tc.want == "" {
				require.Emptyf(t, problems, "合法样例不应报错")
				return
			}
			require.Contains(t, strings.Join(problems, "\n"), tc.want)
		})
	}
}
