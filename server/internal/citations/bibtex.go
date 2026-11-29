// Package citations 文献元数据解析：DOI/arXiv → 可安全写入的 BibTeX 条目。
//
// 边界（HELE-50 方案）：
//   - 只做无状态解析，不读写用户文件、不建表、不做 .bib 解析；
//   - 元数据只来自 Crossref / arXiv 权威接口，失败显式报错，不生成假条目；
//   - 去重与合并由前端基于项目快照完成。
package citations

import (
	"regexp"
	"sort"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// BibEntry 是一条待写入的 BibTeX 记录。字段值保存已转义的 BibTeX 源文本。
type BibEntry struct {
	Type   string
	Key    string
	Fields []BibField
}

// BibField 是条目中的一个字段。
type BibField struct {
	Name  string
	Value string
}

// Field 按名称取字段值（大小写不敏感）。
func (e BibEntry) Field(name string) (string, bool) {
	name = strings.ToLower(name)
	for _, f := range e.Fields {
		if strings.ToLower(f.Name) == name {
			return f.Value, true
		}
	}
	return "", false
}

// SetField 设置或替换字段（大小写不敏感），保持既有顺序。
func (e *BibEntry) SetField(name, value string) {
	lower := strings.ToLower(name)
	for i := range e.Fields {
		if strings.ToLower(e.Fields[i].Name) == lower {
			e.Fields[i].Value = value
			return
		}
	}
	e.Fields = append(e.Fields, BibField{Name: lower, Value: value})
}

// canonicalBibFields 是固定字段顺序：同样输入产生逐字节相同的 .bib。
var canonicalBibFields = []string{
	"author", "title", "journal", "booktitle", "year", "volume", "number",
	"pages", "publisher", "doi", "eprint", "archiveprefix", "primaryclass", "url",
}

var canonicalBibNames = map[string]string{
	"archiveprefix": "archivePrefix",
	"primaryclass":  "primaryClass",
}

// FormatEntry 以固定字段顺序序列化条目。
func FormatEntry(e BibEntry) string {
	var b strings.Builder
	b.WriteString("@")
	b.WriteString(e.Type)
	b.WriteString("{")
	b.WriteString(e.Key)
	seen := make(map[string]bool, len(e.Fields))
	write := func(name, value string) {
		lower := strings.ToLower(name)
		if seen[lower] || strings.TrimSpace(value) == "" {
			return
		}
		seen[lower] = true
		display := lower
		if canonical, ok := canonicalBibNames[lower]; ok {
			display = canonical
		}
		b.WriteString(",\n  ")
		b.WriteString(display)
		b.WriteString(" = {")
		b.WriteString(value)
		b.WriteString("}")
	}
	for _, name := range canonicalBibFields {
		if value, ok := e.Field(name); ok {
			write(name, value)
		}
	}
	rest := make([]BibField, 0, len(e.Fields))
	for _, f := range e.Fields {
		if !seen[strings.ToLower(f.Name)] {
			rest = append(rest, f)
		}
	}
	sort.SliceStable(rest, func(i, j int) bool {
		return strings.ToLower(rest[i].Name) < strings.ToLower(rest[j].Name)
	})
	for _, f := range rest {
		write(f.Name, f.Value)
	}
	b.WriteString("\n}\n")
	return b.String()
}

// FieldsMap 返回按固定顺序的字段视图（供前端合并时插入缺失字段）。
func (e BibEntry) FieldsMap() map[string]string {
	out := make(map[string]string, len(e.Fields))
	for _, name := range canonicalBibFields {
		if value, ok := e.Field(name); ok && strings.TrimSpace(value) != "" {
			display := name
			if canonical, ok := canonicalBibNames[name]; ok {
				display = canonical
			}
			out[display] = value
		}
	}
	for _, f := range e.Fields {
		display := strings.ToLower(f.Name)
		if canonical, ok := canonicalBibNames[display]; ok {
			display = canonical
		}
		if _, ok := out[display]; ok || strings.TrimSpace(f.Value) == "" {
			continue
		}
		out[display] = f.Value
	}
	return out
}

// bibEscaper 转义会破坏 BibTeX 结构的字符。
var bibEscaper = strings.NewReplacer(
	`\`, `\textbackslash{}`,
	`{`, `\{`,
	`}`, `\}`,
	`%`, `\%`,
	`&`, `\&`,
	`$`, `\$`,
	`#`, `\#`,
	`_`, `\_`,
	`^`, `\^{}`,
	`~`, `\~{}`,
)

// EscapeBibValue 转义文本字段；doi/url/eprint 不转义（与 Crossref 导出一致）。
func EscapeBibValue(value string) string { return bibEscaper.Replace(value) }

var htmlTagPattern = regexp.MustCompile(`(?s)<[^>]*>`)

// StripMarkup 去掉 Crossref 标题里常见的 JATS/HTML 标签并解码实体。
func StripMarkup(value string) string {
	value = htmlTagPattern.ReplaceAllString(value, "")
	value = strings.NewReplacer(
		"&amp;", "&", "&lt;", "<", "&gt;", ">", "&quot;", `"`, "&#39;", "'",
	).Replace(value)
	return strings.Join(strings.Fields(value), " ")
}

// ── citekey ──

// citeKeyPattern 是用户可编辑 citekey 的白名单。
var citeKeyPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_:.\-+/]{0,63}$`)

// ValidCiteKey 校验用户提交的 citekey。
func ValidCiteKey(key string) bool { return citeKeyPattern.MatchString(key) }

// titleStopWords 不参与 citekey 的虚词（控制长度与可读性）。
var titleStopWords = map[string]bool{
	"a": true, "an": true, "the": true, "of": true, "on": true, "in": true,
	"for": true, "and": true, "to": true, "with": true, "using": true,
	"towards": true, "toward": true, "from": true, "by": true, "at": true,
	"as": true, "is": true, "are": true, "be": true, "via": true, "into": true,
}

// GenerateCiteKey 生成 <第一作者姓><年份><标题首个实词>，只保留 ASCII 字母数字。
// 全为 CJK 时回退 ref<年份>；两者都没有时回退 ref。
func GenerateCiteKey(family, year, title string) string {
	familyPart := asciiWord(family)
	yearPart := digitsOnly(year)
	titlePart := firstTitleWord(title)

	key := familyPart + yearPart + titlePart
	if familyPart == "" && titlePart == "" {
		key = "ref" + yearPart
	}
	if key == "" {
		key = "ref"
	}
	if len(key) > 64 {
		key = key[:64]
	}
	return key
}

func asciiWord(value string) string {
	decomposed := norm.NFD.String(value)
	var b strings.Builder
	for _, r := range decomposed {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		r = unicode.ToLower(r)
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func digitsOnly(value string) string {
	var b strings.Builder
	for _, r := range value {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func firstTitleWord(title string) string {
	for _, raw := range strings.FieldsFunc(title, func(r rune) bool {
		return unicode.IsSpace(r) || strings.ContainsRune("-–—:;,./()[]{}\"'`", r)
	}) {
		word := asciiWord(raw)
		if len(word) < 2 || titleStopWords[word] {
			continue
		}
		if len(word) > 16 {
			word = word[:16]
		}
		return word
	}
	return ""
}
