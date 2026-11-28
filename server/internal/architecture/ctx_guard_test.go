// Package architecture 把历史坑点固化为可执行的架构门禁。本包只有测试：
// 不进生产二进制，随 `go test ./internal/...` 自动运行，不引入新依赖。
package architecture

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// 本门禁是绊线，不是证明：只覆盖「同函数内 c.Request.Context() 及其局部别名
// 进入 go 语句」这一种最常见的逃逸形态。跨函数传递（把请求 ctx 存进字段、
// 交给 service 再起 goroutine）抓不到，由 review 兜底——不要对外宣称绝对安全。
//
// 豁免必须走台账，禁止裸 disable：
//
//	//arch:allow-request-ctx: owner=<负责人> reason=<原因> expires=YYYY-MM-DD
//
// 单行注释、必须与被豁免的 go 语句同一行；过期、缺字段、没有对应违例都会失败。
var requestCtxDirectiveRE = regexp.MustCompile(`^//\s*arch:allow-request-ctx:\s*owner=(\S+)\s+reason=(.+?)\s+expires=(\d{4}-\d{2}-\d{2})\s*$`)

type ctxEscape struct {
	pos token.Position
	via string
}

// checkRequestCtxEscapes 检查单个文件。handler 文件（绑定 *gin.Context）里
// 后台 goroutine 不得引用请求 ctx：请求结束会取消它，Run/任务随之半途而废
// （HELE-77 同型故障的预防性规则，不是 HELE-77 的复现——那次根因是超时配置）。
func checkRequestCtxEscapes(filename string, src []byte, today time.Time) (handlerFile bool, escapes []ctxEscape, problems []string, err error) {
	// 绝大多数文件既不是 handler 也没有豁免台账，先按字节预筛再解析，
	// 让门禁跑全仓也只付 AST 的钱（~30 个文件）。
	if !bytes.Contains(src, []byte("gin.Context")) && !bytes.Contains(src, []byte("arch:allow-request-ctx")) {
		return false, nil, nil, nil
	}
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, filename, src, parser.ParseComments|parser.SkipObjectResolution)
	if err != nil {
		return false, nil, nil, err
	}
	directives := parseCtxDirectives(fset, file, today, &problems)
	handlerFile = bindsGinContext(file)
	if !handlerFile {
		for line, d := range directives {
			if d.invalid == "" && !d.used {
				problems = append(problems, fmt.Sprintf("%s:%d: 豁免台账登记在非 handler 文件里，没有可豁免的后台 goroutine", filename, line))
			}
		}
		return false, nil, problems, nil
	}

	scan := func(body *ast.BlockStmt) {
		aliases := requestCtxAliases(body)
		ast.Inspect(body, func(n ast.Node) bool {
			if _, ok := n.(*ast.FuncLit); ok {
				return false // 闭包自己的 body 单独分析
			}
			goStmt, ok := n.(*ast.GoStmt)
			if !ok {
				return true
			}
			found := goStmtEscapes(fset, goStmt, aliases)
			if d, ok := directives[fset.Position(goStmt.Pos()).Line]; ok && d.invalid == "" && len(found) > 0 {
				d.used = true
				found = nil
			}
			escapes = append(escapes, found...)
			return false
		})
	}
	ast.Inspect(file, func(n ast.Node) bool {
		switch fn := n.(type) {
		case *ast.FuncDecl:
			if fn.Body != nil {
				scan(fn.Body)
			}
		case *ast.FuncLit:
			scan(fn.Body)
		}
		return true
	})
	for line, d := range directives {
		if d.invalid == "" && !d.used {
			problems = append(problems, fmt.Sprintf("%s:%d: 豁免台账没有被任何违例使用，请删除", filename, line))
		}
	}
	return true, escapes, problems, nil
}

type ctxDirective struct {
	invalid string // 非空表示这条台账无效（格式错误/已过期），不产生豁免
	used    bool
}

func parseCtxDirectives(fset *token.FileSet, file *ast.File, today time.Time, problems *[]string) map[int]*ctxDirective {
	out := map[int]*ctxDirective{}
	for _, group := range file.Comments {
		for _, comment := range group.List {
			text := strings.TrimSpace(comment.Text)
			if !strings.Contains(text, "arch:allow-request-ctx") {
				continue
			}
			pos := fset.Position(comment.Pos())
			m := requestCtxDirectiveRE.FindStringSubmatch(text)
			if m == nil {
				*problems = append(*problems, fmt.Sprintf("%s:%d: 豁免台账格式错误，应为 //arch:allow-request-ctx: owner=<负责人> reason=<原因> expires=YYYY-MM-DD（单行、与被豁免的 go 语句同一行）", pos.Filename, pos.Line))
				out[pos.Line] = &ctxDirective{invalid: "format"}
				continue
			}
			expires, parseErr := time.Parse("2006-01-02", m[3])
			if parseErr != nil || expires.Before(today) {
				*problems = append(*problems, fmt.Sprintf("%s:%d: 豁免台账已过期（expires=%s），请重新评估并更新到期日", pos.Filename, pos.Line, m[3]))
				out[pos.Line] = &ctxDirective{invalid: "expired"}
				continue
			}
			out[pos.Line] = &ctxDirective{}
		}
	}
	return out
}

// requestCtxAliases 收集同一函数内由 c.Request.Context() 派生的局部变量名。
// 宁漏勿误报：任何一次被赋成非请求值（如 context.Background()）就整体放弃该名字。
func requestCtxAliases(body *ast.BlockStmt) map[string]bool {
	aliases := map[string]bool{}
	poisoned := map[string]bool{}
	assign := func(lhs, rhs []ast.Expr) bool {
		if len(rhs) == 0 {
			return false
		}
		changed := false
		for i, l := range lhs {
			name, ok := l.(*ast.Ident)
			if !ok || name.Name == "_" {
				continue
			}
			var value ast.Expr
			switch {
			case len(rhs) == len(lhs):
				value = rhs[i]
			case len(rhs) == 1:
				if i > 0 {
					continue
				}
				value = rhs[0]
			default:
				continue
			}
			if isWithoutCancelCall(value) {
				continue // 显式脱钩：允许进后台
			}
			if aliasReferences(value, aliases) {
				if !aliases[name.Name] {
					aliases[name.Name] = true
					changed = true
				}
			} else {
				poisoned[name.Name] = true
			}
		}
		return changed
	}
	for changed := true; changed; {
		changed = false
		ast.Inspect(body, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.FuncLit:
				return false
			case *ast.AssignStmt:
				if assign(node.Lhs, node.Rhs) {
					changed = true
				}
			case *ast.DeclStmt:
				gen, ok := node.Decl.(*ast.GenDecl)
				if !ok {
					return true
				}
				for _, spec := range gen.Specs {
					valueSpec, ok := spec.(*ast.ValueSpec)
					if !ok {
						continue
					}
					lhs := make([]ast.Expr, len(valueSpec.Names))
					for i, name := range valueSpec.Names {
						lhs[i] = name
					}
					if assign(lhs, valueSpec.Values) {
						changed = true
					}
				}
			}
			return true
		})
	}
	for name := range poisoned {
		delete(aliases, name)
	}
	return aliases
}

func goStmtEscapes(fset *token.FileSet, stmt *ast.GoStmt, aliases map[string]bool) []ctxEscape {
	// 选择器的 Sel 与结构体字面量的 key 不是变量引用（b.ctx / runContext{ctx: ...}），
	// 先收集起来排除，避免把同名字段当成别名。
	notAVariable := map[*ast.Ident]bool{}
	ast.Inspect(stmt.Call, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.SelectorExpr:
			notAVariable[x.Sel] = true
		case *ast.KeyValueExpr:
			if key, ok := x.Key.(*ast.Ident); ok {
				notAVariable[key] = true
			}
		}
		return true
	})

	var out []ctxEscape
	seen := map[token.Pos]bool{}
	ast.Inspect(stmt.Call, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.CallExpr:
			if isWithoutCancelCall(x) {
				return false // 显式脱钩的子树整体跳过
			}
			if isRequestCtxCall(x) && !seen[x.Pos()] {
				seen[x.Pos()] = true
				out = append(out, ctxEscape{pos: fset.Position(x.Pos()), via: "c.Request.Context()"})
			}
		case *ast.Ident:
			if !notAVariable[x] && aliases[x.Name] && !seen[x.Pos()] {
				seen[x.Pos()] = true
				out = append(out, ctxEscape{pos: fset.Position(x.Pos()), via: x.Name})
			}
		}
		return true
	})
	return out
}

// aliasReferences 判断表达式是否引用了请求 ctx（直接调用或已登记的别名）。
func aliasReferences(expr ast.Expr, aliases map[string]bool) bool {
	notAVariable := map[*ast.Ident]bool{}
	ast.Inspect(expr, func(n ast.Node) bool {
		if sel, ok := n.(*ast.SelectorExpr); ok {
			notAVariable[sel.Sel] = true
		}
		return true
	})
	found := false
	ast.Inspect(expr, func(n ast.Node) bool {
		if found {
			return false
		}
		switch x := n.(type) {
		case *ast.CallExpr:
			if isRequestCtxCall(x) {
				found = true
				return false
			}
		case *ast.Ident:
			if !notAVariable[x] && aliases[x.Name] {
				found = true
				return false
			}
		}
		return true
	})
	return found
}

func isRequestCtxCall(expr ast.Expr) bool {
	call, ok := expr.(*ast.CallExpr)
	if !ok || len(call.Args) != 0 {
		return false
	}
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != "Context" {
		return false
	}
	req, ok := sel.X.(*ast.SelectorExpr)
	return ok && req.Sel.Name == "Request"
}

func isWithoutCancelCall(expr ast.Expr) bool {
	call, ok := expr.(*ast.CallExpr)
	if !ok {
		return false
	}
	sel, ok := call.Fun.(*ast.SelectorExpr)
	return ok && sel.Sel.Name == "WithoutCancel"
}

func bindsGinContext(file *ast.File) bool {
	found := false
	ast.Inspect(file, func(n ast.Node) bool {
		if found {
			return false
		}
		sel, ok := n.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		ident, ok := sel.X.(*ast.Ident)
		if ok && ident.Name == "gin" && sel.Sel.Name == "Context" {
			found = true
		}
		return true
	})
	return found
}

// TestNoRequestContextEscape 扫描 server/internal 的生产代码（不含测试与
// 生成码），把「请求 ctx 进后台 goroutine」变成提交即拦的门禁。
func TestNoRequestContextEscape(t *testing.T) {
	root := filepath.Join("..", "..") // server/
	today := time.Now().UTC().Truncate(24 * time.Hour)
	var (
		handlerFiles int
		problems     []string
	)
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			if name := entry.Name(); name == "testdata" || name == "vendor" || name == "node_modules" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		rel, relErr := filepath.Rel(root, path)
		if relErr != nil {
			return relErr
		}
		rel = filepath.ToSlash(rel)
		// 生成码不做风格约束；门禁自身不扫自己（注释里就写着指令格式）。
		if strings.HasPrefix(rel, "internal/store/query/") || strings.HasPrefix(rel, "internal/architecture/") {
			return nil
		}
		src, readErr := os.ReadFile(path)
		if readErr != nil {
			return readErr
		}
		handlerFile, escapes, fileProblems, checkErr := checkRequestCtxEscapes(rel, src, today)
		if checkErr != nil {
			return fmt.Errorf("%s: %w", rel, checkErr)
		}
		if handlerFile {
			handlerFiles++
		}
		problems = append(problems, fileProblems...)
		for _, esc := range escapes {
			problems = append(problems, fmt.Sprintf("%s:%d: 后台 goroutine 引用了请求 ctx（%s）；请求结束会取消它，请改用进程级 ctx 或显式 context.WithoutCancel", esc.pos.Filename, esc.pos.Line, esc.via))
		}
		return nil
	})
	require.NoError(t, err)
	if handlerFiles < 20 {
		t.Fatalf("只扫描到 %d 个 handler 文件，门禁扫描范围可能已失效（仓库实际有 20+）", handlerFiles)
	}
	if len(problems) > 0 {
		t.Fatalf("请求 ctx 逃逸门禁失败：\n%s", strings.Join(problems, "\n"))
	}
}

// TestRequestCtxGuardFixtures 双向自测：故意违例必须红，合法写法必须绿。
// 只证明「能抓」不够——专有名词、合法 fan-out、WithoutCancel 都不能误杀。
func TestRequestCtxGuardFixtures(t *testing.T) {
	today := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	const header = "package fixture\n\nimport (\n\t\"context\"\n\n\t\"github.com/gin-gonic/gin\"\n)\n\n"
	cases := []struct {
		name         string
		body         string
		wantEscapes  int
		wantProblems []string
	}{
		{
			name:        "直接调用被抓",
			body:        "func handler(c *gin.Context) {\n\tgo func() { _ = c.Request.Context() }()\n}\n",
			wantEscapes: 1,
		},
		{
			name:        "同函数别名被抓",
			body:        "func handler(c *gin.Context) {\n\tctx := c.Request.Context()\n\tgo func() { _ = ctx }()\n}\n",
			wantEscapes: 1,
		},
		{
			name:        "别名链被抓",
			body:        "func handler(c *gin.Context) {\n\tctx := c.Request.Context()\n\talias := ctx\n\tgo func() { _ = alias }()\n}\n",
			wantEscapes: 1,
		},
		{
			name:        "后台 ctx 合法",
			body:        "func handler(c *gin.Context) {\n\t_ = c\n\tgo func() { _ = context.Background() }()\n}\n",
			wantEscapes: 0,
		},
		{
			name:        "WithoutCancel 显式脱钩合法",
			body:        "func handler(c *gin.Context) {\n\tctx := context.WithoutCancel(c.Request.Context())\n\tgo func() { _ = ctx }()\n}\n",
			wantEscapes: 0,
		},
		{
			name:        "go 语句内联 WithoutCancel 合法",
			body:        "func handler(c *gin.Context) {\n\tgo func() { _ = context.WithoutCancel(c.Request.Context()) }()\n}\n",
			wantEscapes: 0,
		},
		{
			name:        "函数参数 fan-out 合法",
			body:        "func handler(c *gin.Context) {\n\tload(c.Request.Context())\n}\n\nfunc load(ctx context.Context) {\n\tgo func() { _ = ctx }()\n}\n",
			wantEscapes: 0,
		},
		{
			name:        "重新赋值为后台 ctx 不误报",
			body:        "func handler(c *gin.Context) {\n\tctx := c.Request.Context()\n\tctx = context.Background()\n\tgo func() { _ = ctx }()\n}\n",
			wantEscapes: 0,
		},
		{
			name:        "同名字段不是别名",
			body:        "type box struct{ ctx context.Context }\n\nfunc handler(c *gin.Context, b box) {\n\t_ = c\n\tgo func() { _ = b.ctx }()\n}\n",
			wantEscapes: 0,
		},
		{
			name:        "有效台账可豁免",
			body:        "func handler(c *gin.Context) {\n\tctx := c.Request.Context()\n\tgo func() { _ = ctx }() //arch:allow-request-ctx: owner=@dev reason=必须继承请求取消 见设计文档 expires=2099-01-01\n}\n",
			wantEscapes: 0,
		},
		{
			name:         "过期台账不生效且报错",
			body:         "func handler(c *gin.Context) {\n\tctx := c.Request.Context()\n\tgo func() { _ = ctx }() //arch:allow-request-ctx: owner=@dev reason=过期样例 expires=2000-01-01\n}\n",
			wantEscapes:  1,
			wantProblems: []string{"已过期"},
		},
		{
			name:         "无对应违例的台账报错",
			body:         "func handler(c *gin.Context) {\n\t_ = c\n\tgo func() { _ = context.Background() }() //arch:allow-request-ctx: owner=@dev reason=空挂台账 expires=2099-01-01\n}\n",
			wantEscapes:  0,
			wantProblems: []string{"没有被任何违例使用"},
		},
		{
			name:         "台账格式错误报错",
			body:         "func handler(c *gin.Context) {\n\tctx := c.Request.Context()\n\tgo func() { _ = ctx }() //arch:allow-request-ctx: 只是写个原因\n}\n",
			wantEscapes:  1,
			wantProblems: []string{"格式错误"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			handlerFile, escapes, problems, err := checkRequestCtxEscapes("fixture.go", []byte(header+tc.body), today)
			require.NoError(t, err)
			require.True(t, handlerFile)
			require.Len(t, escapes, tc.wantEscapes)
			for _, want := range tc.wantProblems {
				found := false
				for _, problem := range problems {
					if strings.Contains(problem, want) {
						found = true
						break
					}
				}
				require.Truef(t, found, "期望问题包含 %q，实际：%v", want, problems)
			}
			if len(tc.wantProblems) == 0 {
				require.Empty(t, problems)
			}
		})
	}
}

// TestRequestCtxGuardSkipsNonHandlers 非 handler 文件（如 rag 的测试 goroutine、
// 生成码）不在门禁范围；这条防止规则被扩大成误报源。
func TestRequestCtxGuardSkipsNonHandlers(t *testing.T) {
	today := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	src := "package fixture\n\nimport \"context\"\n\nfunc worker(ctx context.Context) {\n\tgo func() { _ = ctx }()\n}\n"
	handlerFile, escapes, problems, err := checkRequestCtxEscapes("worker.go", []byte(src), today)
	require.NoError(t, err)
	require.False(t, handlerFile)
	require.Empty(t, escapes)
	require.Empty(t, problems)
}
