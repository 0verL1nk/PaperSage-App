package architecture

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// 本门禁只覆盖「静态可判定的用户可见错误文案」：
//  1. httpapi.APIError 复合字面量里的 Info 字符串；
//  2. Info 直接拼接原始 error（err.Error() 或 fmt.Sprintf 的 %v/%s 参数）；
//  3. httpapi.BadRequest / Unauthorized / Forbidden 与各包 conflict(...) 的字符串实参
//     （同样经 friendlyErrorMessage 原样透给用户，前端禁用词表管不到后端）。
//
// 经变量 / ServiceError / ContractError 转发的动态文案不在静态可达范围，由 review
// 兜底——不要对外宣称绝对安全。已知残留：server/internal/latex/service.go 的
// ServiceError.Msg 仍有多条英文/原始错误文案，属后续批次。
//
// 判据（读者是第一次写论文的学生）：
//   - 含中文的文案不得出现内部标识：camelCase / snake_case / Run / slug / CORS /
//     HTTP / stack / nil pointer / context canceled；LaTeX 等专有名词先遮蔽。
//   - 纯英文文案必须已登记在 frontend/src/services/errors.ts 的 INFO_ZH（或前缀表），
//     否则展示层原样透出，用户会直接看到英文。
//
// errorCopyBannedTerms 是 docs/frontend/ux-copy.md 术语表的服务端镜像：
// 后端错误文案会经 friendlyErrorMessage 原样透出，前端 ESLint 词表扫不到。
var errorCopyBannedTerms = []string{"产物", "修订", "候选"}

var (
	errorCopyCamelCase = regexp.MustCompile(`[a-z][A-Z]`)
	errorCopySnakeCase = regexp.MustCompile(`[a-z0-9]_[a-z0-9]`)
	errorCopyHan       = regexp.MustCompile(`\p{Han}`)
	errorCopyInternals = regexp.MustCompile(`\b(Run|slug|CORS|HTTP|stack|nil pointer|context canceled)\b`)
	infoZHKeyLine      = regexp.MustCompile(`^\s*'([^']+)':\s*'`)
	infoZHPrefixLine   = regexp.MustCompile(`^\s*\['([^']+)',\s*'`)
	// LaTeX 的 aT 会命中 camelCase 启发式；arXiv / BibTeX 同理（架构守门人评审）。
	errorCopyProperNouns = []string{"LaTeX", "BibTeX", "arXiv"}
)

// frontendErrorCopy 是 errors.ts 里 INFO_ZH / INFO_ZH_PREFIX 的镜像，
// 用来证明英文契约串在展示层确有中文映射，不会英文直出。
type frontendErrorCopy struct {
	exact    map[string]bool
	prefixes []string
}

func (d *frontendErrorCopy) translates(s string) bool {
	if d.exact[s] {
		return true
	}
	for _, prefix := range d.prefixes {
		if strings.HasPrefix(s, prefix) {
			return true
		}
	}
	return false
}

func loadFrontendErrorCopy(t *testing.T) *frontendErrorCopy {
	t.Helper()
	path := filepath.Join("..", "..", "..", "frontend", "src", "services", "errors.ts")
	src, err := os.ReadFile(path)
	require.NoErrorf(t, err, "读取 %s 失败：用户可见错误文案门禁需要 frontend + server 的完整仓库", path)
	dict := &frontendErrorCopy{exact: map[string]bool{}}
	for _, line := range strings.Split(string(src), "\n") {
		if m := infoZHKeyLine.FindStringSubmatch(line); m != nil {
			dict.exact[m[1]] = true
		} else if m := infoZHPrefixLine.FindStringSubmatch(line); m != nil {
			dict.prefixes = append(dict.prefixes, m[1])
		}
	}
	require.Greaterf(t, len(dict.exact), 50, "INFO_ZH 只解析出 %d 条，errors.ts 结构可能已变化", len(dict.exact))
	return dict
}

// checkInfoCopy 检查一条静态可见的用户文案。返回空表示通过。
func checkInfoCopy(s string, dict *frontendErrorCopy) []string {
	if s == "" {
		return nil
	}
	if !errorCopyHan.MatchString(s) {
		if dict.translates(s) {
			return nil
		}
		return []string{fmt.Sprintf("Info 是不含中文的英文串且未在 frontend/src/services/errors.ts 的 INFO_ZH 登记，用户会直接看到英文：%q", s)}
	}
	masked := s
	for _, noun := range errorCopyProperNouns {
		masked = strings.ReplaceAll(masked, noun, strings.Repeat("x", len(noun)))
	}
	var problems []string
	if m := errorCopyCamelCase.FindString(masked); m != "" {
		problems = append(problems, fmt.Sprintf("Info 含内部标识 %q（camelCase），请改成学生能懂的中文：%q", m, s))
	}
	if m := errorCopySnakeCase.FindString(masked); m != "" {
		problems = append(problems, fmt.Sprintf("Info 含内部标识 %q（snake_case），请改成学生能懂的中文：%q", m, s))
	}
	if m := errorCopyInternals.FindString(masked); m != "" {
		problems = append(problems, fmt.Sprintf("Info 含内部术语 %q，请改成学生能懂的中文：%q", m, s))
	}
	return append(problems, bannedCopyProblems(s)...)
}

// bannedCopyProblems 只查界面术语表禁用词；供错误构造函数实参复用。
func bannedCopyProblems(s string) []string {
	var problems []string
	for _, term := range errorCopyBannedTerms {
		if strings.Contains(s, term) {
			problems = append(problems, fmt.Sprintf("文案用了内部术语 %q，请换成学生能懂的说法（整理记录 / 版本 / 待确认）：%q", term, s))
		}
	}
	return problems
}

// checkCallCopy 校验错误构造函数的中文字符串实参。这类调用量大、历史长，
// 这里只挡学生会误解的术语，不重复 APIError 的 camelCase / 英文映射检查。
func checkCallCopy(s string) []string {
	if s == "" || !errorCopyHan.MatchString(s) {
		return nil
	}
	return bannedCopyProblems(s)
}

// isUserCopyCall 判断调用是否属于会把实参直接展示给用户的错误构造函数。
// httpapi.NotFound 的实参是英文资源键（如 "Revision"），不在此列。
func isUserCopyCall(call *ast.CallExpr) bool {
	switch fn := call.Fun.(type) {
	case *ast.Ident:
		return fn.Name == "conflict"
	case *ast.SelectorExpr:
		pkg, ok := fn.X.(*ast.Ident)
		if !ok || pkg.Name != "httpapi" {
			return false
		}
		switch fn.Sel.Name {
		case "BadRequest", "Unauthorized", "Forbidden":
			return true
		}
	}
	return false
}

// infoCopyTexts 取 Info 里静态可见的文案：字符串字面量，或 fmt.Sprintf 的格式串。
func infoCopyTexts(expr ast.Expr) []string {
	switch v := expr.(type) {
	case *ast.BasicLit:
		if v.Kind == token.STRING {
			if s, err := strconv.Unquote(v.Value); err == nil {
				return []string{s}
			}
		}
	case *ast.CallExpr:
		if sel, ok := v.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "Sprintf" && len(v.Args) > 0 {
			if format, ok := v.Args[0].(*ast.BasicLit); ok && format.Kind == token.STRING {
				if s, err := strconv.Unquote(format.Value); err == nil {
					return []string{s}
				}
			}
		}
	}
	return nil
}

// infoLeaksRawError 判断 Info 是否把原始 error 文本拼进用户文案：
// err.Error()，或 fmt.Sprintf 用 %v/%s 格式化了一个 error 变量/表达式。
// 这类文案会把连接地址、内部状态等细节甩给学生（R3-6 同型）。
func infoLeaksRawError(expr ast.Expr) bool {
	leak := false
	ast.Inspect(expr, func(n ast.Node) bool {
		if leak {
			return false
		}
		call, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		if sel.Sel.Name == "Error" && len(call.Args) == 0 {
			leak = true
			return false
		}
		if sel.Sel.Name != "Sprintf" || len(call.Args) < 2 {
			return true
		}
		format, ok := call.Args[0].(*ast.BasicLit)
		if !ok || format.Kind != token.STRING {
			return true
		}
		text, err := strconv.Unquote(format.Value)
		if err != nil || (!strings.Contains(text, "%v") && !strings.Contains(text, "%s")) {
			return true
		}
		for _, arg := range call.Args[1:] {
			if isErrorArg(arg) {
				leak = true
				return false
			}
		}
		return true
	})
	return leak
}

func isErrorArg(expr ast.Expr) bool {
	switch v := expr.(type) {
	case *ast.Ident:
		name := strings.ToLower(v.Name)
		return name == "err" || strings.HasSuffix(name, "err")
	case *ast.CallExpr:
		sel, ok := v.Fun.(*ast.SelectorExpr)
		return ok && sel.Sel.Name == "Error" && len(v.Args) == 0
	}
	return false
}

func isAPIErrorLiteralType(expr ast.Expr) bool {
	switch t := expr.(type) {
	case *ast.Ident:
		return t.Name == "APIError"
	case *ast.SelectorExpr:
		return t.Sel.Name == "APIError"
	}
	return false
}

// checkErrorCopyFile 检查单个文件，返回检查到的 Info 字面量数与问题列表。
func checkErrorCopyFile(filename string, src []byte, dict *frontendErrorCopy) (checked int, problems []string) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, filename, src, parser.SkipObjectResolution)
	if err != nil {
		return 0, []string{fmt.Sprintf("%s: 解析失败: %v", filename, err)}
	}
	ast.Inspect(file, func(n ast.Node) bool {
		switch node := n.(type) {
		case *ast.CompositeLit:
			if !isAPIErrorLiteralType(node.Type) {
				return true
			}
			for _, elt := range node.Elts {
				kv, ok := elt.(*ast.KeyValueExpr)
				if !ok {
					continue
				}
				key, ok := kv.Key.(*ast.Ident)
				if !ok || key.Name != "Info" {
					continue
				}
				checked++
				pos := fset.Position(kv.Value.Pos())
				report := func(msg string) {
					problems = append(problems, fmt.Sprintf("%s:%d: %s", pos.Filename, pos.Line, msg))
				}
				if infoLeaksRawError(kv.Value) {
					report("Info 直接拼接了原始 error 文本，用户会看到内部细节；请改为固定中文提示，并在服务端记录原始错误")
				}
				for _, text := range infoCopyTexts(kv.Value) {
					for _, problem := range checkInfoCopy(text, dict) {
						report(problem)
					}
				}
			}
		case *ast.CallExpr:
			if !isUserCopyCall(node) || len(node.Args) == 0 {
				return true
			}
			checked++
			pos := fset.Position(node.Args[0].Pos())
			for _, text := range infoCopyTexts(node.Args[0]) {
				for _, problem := range checkCallCopy(text) {
					problems = append(problems, fmt.Sprintf("%s:%d: %s", pos.Filename, pos.Line, problem))
				}
			}
		}
		return true
	})
	return checked, problems
}

// TestAPIErrorInfoHasNoInternals 防复发 R3-2：扫描 server/internal 的生产代码
// （不含测试、生成码与本包），把内部字段名 / 未翻译英文 / 原始 error 文本
// 进入用户可见错误文案变成提交即拦的门禁。
func TestAPIErrorInfoHasNoInternals(t *testing.T) {
	dict := loadFrontendErrorCopy(t)
	root := filepath.Join("..", "..") // server/
	var (
		checked  int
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
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		rel, relErr := filepath.Rel(root, path)
		if relErr != nil {
			return relErr
		}
		rel = filepath.ToSlash(rel)
		// 生成码不做风格约束；门禁自身不扫自己（fixture 里就写着反例）。
		if strings.HasPrefix(rel, "internal/architecture/") || strings.HasPrefix(rel, "internal/store/query/") {
			return nil
		}
		src, readErr := os.ReadFile(path)
		if readErr != nil {
			return readErr
		}
		fileChecked, fileProblems := checkErrorCopyFile(rel, src, dict)
		checked += fileChecked
		problems = append(problems, fileProblems...)
		return nil
	})
	require.NoError(t, err)
	if checked < 120 {
		t.Fatalf("只检查到 %d 个 APIError.Info 字面量，门禁扫描范围可能已失效（仓库实际有 150+）", checked)
	}
	if len(problems) > 0 {
		t.Fatalf("用户可见错误文案门禁失败：\n%s", strings.Join(problems, "\n"))
	}
}

// TestErrorCopyGuardFixtures 双向自测：故意违例必须红，合法写法必须绿。
// 只证明「能抓」不够——专有名词、已登记英文契约串、非 error 参数的格式化
// 都不能误杀（架构守门人评审要求）。
func TestErrorCopyGuardFixtures(t *testing.T) {
	dict := &frontendErrorCopy{
		exact:    map[string]bool{"Internal server error": true},
		prefixes: []string{"Unsupported file type: "},
	}
	const header = "package fixture\n\n"
	cases := []struct {
		name string
		body string
		want []string
	}{
		{
			name: "中文混入 camelCase 被抓",
			body: `func f() { _ = &httpapi.APIError{Code: 400, Info: "缺少 expectedThreadVersion：请先读取会话版本"} }`,
			want: []string{"camelCase"},
		},
		{
			name: "中文混入 Run 被抓",
			body: `func f() { _ = &httpapi.APIError{Code: 409, Info: "Run 仍在执行，不能重试"} }`,
			want: []string{"内部术语"},
		},
		{
			name: "snake_case 被抓",
			body: `func f() { _ = &httpapi.APIError{Code: 400, Info: "请检查 base_url 配置"} }`,
			want: []string{"snake_case"},
		},
		{
			name: "slug 被抓",
			body: `func f() { _ = &httpapi.APIError{Code: 400, Info: "slug 不能为空"} }`,
			want: []string{"slug"},
		},
		{
			name: "禁用词 产物 被抓",
			body: `func f() { _ = &httpapi.APIError{Code: 400, Info: "不支持的产物类型"} }`,
			want: []string{"产物"},
		},
		{
			name: "BadRequest 禁用词被抓",
			body: `func f() error { return httpapi.BadRequest("修订号不存在") }`,
			want: []string{"修订"},
		},
		{
			name: "conflict 禁用词被抓",
			body: `func f() error { return conflict("候选版本已存在") }`,
			want: []string{"候选"},
		},
		{
			name: "NotFound 英文资源键不参与检查",
			body: `func f() error { return httpapi.NotFound("Revision") }`,
		},
		{
			name: "未登记英文被抓",
			body: `func f() { _ = &httpapi.APIError{Code: 400, Info: "Something went wrong"} }`,
			want: []string{"未在 frontend"},
		},
		{
			name: "直接拼 err.Error 被抓",
			body: `func f(err error) { _ = &httpapi.APIError{Code: 502, Info: err.Error()} }`,
			want: []string{"原始 error"},
		},
		{
			name: "Sprintf 拼 error 被抓",
			body: `func f(err error) { _ = &httpapi.APIError{Code: 502, Info: fmt.Sprintf("读取失败：%v", err)} }`,
			want: []string{"原始 error"},
		},
		{
			name: "专有名词 LaTeX 合法",
			body: `func f() { _ = &httpapi.APIError{Code: 500, Info: "默认 LaTeX 模板创建失败，项目未创建，请重试"} }`,
		},
		{
			name: "专有名词 arXiv 合法",
			body: `func f() { _ = &httpapi.APIError{Code: 400, Info: "无法解析 arXiv 编号，请检查后重试"} }`,
		},
		{
			name: "专有名词 BibTeX 合法",
			body: `func f() { _ = &httpapi.APIError{Code: 400, Info: "BibTeX 条目格式不正确"} }`,
		},
		{
			name: "已登记英文契约串合法",
			body: `func f() { _ = &httpapi.APIError{Code: 500, Info: "Internal server error"} }`,
		},
		{
			name: "前缀映射的英文格式串合法",
			body: `func f(contentType string) { _ = &httpapi.APIError{Code: 400, Info: fmt.Sprintf("Unsupported file type: %s", contentType)} }`,
		},
		{
			name: "中文模板 + 非 error 参数合法",
			body: `func f(maxMB int) { _ = &httpapi.APIError{Code: 400, Info: fmt.Sprintf("文件大小不能超过 %d MB", maxMB)} }`,
		},
		{
			name: "非字面量无法静态判定不误报",
			body: `func f(msg string) { _ = &httpapi.APIError{Code: 400, Info: msg} }`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, problems := checkErrorCopyFile("fixture.go", []byte(header+tc.body), dict)
			if len(tc.want) == 0 {
				require.Emptyf(t, problems, "合法样例不应报错")
				return
			}
			joined := strings.Join(problems, "\n")
			for _, want := range tc.want {
				require.Containsf(t, joined, want, "期望命中 %q，实际：%s", want, joined)
			}
		})
	}
}
