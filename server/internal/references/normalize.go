// Package references 实现结构化参考文献库与项目内 .bib 的三方同步。
//
// 事实源定位：project_references 是结构化事实源，.bib 是编译输入与交换格式；
// 二者用 F（文件条目规范哈希）/ D（sync_hash）/ B（bib_sync_hash）做可判定同步。
// 本包只做确定性变换，不做任何「猜标题/猜作者」或语义判断。
package references

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// 规范化与解析行为版本：变更任一行为必须升对应版本，
// 否则历史 bib_sync_hash 与 planToken 会失去意义。
const (
	IdentityVersion       = "identity-v1"
	BibRenderVersion      = "bib-render-v1"
	BibParserVersion      = "bib-v1"
	CrossrefParserVersion = "crossref-v1"
	ArxivParserVersion    = "arxiv-v1"
	PlanVersion           = "plan-v2"
	SnapshotVersion       = "snap-v1"
	ResolvedVersion       = "ref-import-v1"
	PayloadVersion        = "payload-v1"
)

// Author 是结构化作者。family+given 优先，无法拆分时落 literal。
type Author struct {
	Family  string `json:"family,omitempty"`
	Given   string `json:"given,omitempty"`
	Literal string `json:"literal,omitempty"`
}

// NormalizeText 是标题/姓名归一化：NFKC → 小写 → 只保留字母与数字。
// 该函数只用于哈希与查重，不用于展示。
func NormalizeText(s string) string {
	s = strings.ToLower(norm.NFKC.String(s))
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// NormalizeTitle 与前端 normalizeBibTitle 对齐：去花括号与 LaTeX 命令、
// 小写、去标点、压缩空白。用于标题查重。
func NormalizeTitle(title string) string {
	var b strings.Builder
	skipCommand := false
	for _, r := range title {
		switch {
		case r == '{' || r == '}':
			continue
		case r == '\\':
			skipCommand = true
			continue
		case skipCommand:
			if unicode.IsLetter(r) {
				continue
			}
			skipCommand = false
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsSpace(r) {
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

// CleanDOI 去掉常见前缀并小写；不判断 DOI 是否存在。
func CleanDOI(raw string) string {
	v := strings.ToLower(strings.TrimSpace(norm.NFKC.String(raw)))
	for _, prefix := range []string{
		"https://doi.org/", "http://doi.org/", "https://dx.doi.org/",
		"http://dx.doi.org/", "doi:",
	} {
		if strings.HasPrefix(v, prefix) {
			v = strings.TrimSpace(v[len(prefix):])
			break
		}
	}
	return v
}

// CleanArxiv 去掉 arXiv: 前缀与 vN 版本后缀。
func CleanArxiv(raw string) string {
	v := strings.TrimSpace(norm.NFKC.String(raw))
	lower := strings.ToLower(v)
	if strings.HasPrefix(lower, "arxiv:") {
		v = strings.TrimSpace(v[len("arxiv:"):])
	}
	if i := strings.LastIndexByte(v, 'v'); i > 0 {
		if _, err := strconv.Atoi(v[i+1:]); err == nil {
			v = v[:i]
		}
	}
	return v
}

// SplitAuthors 按顶层 " and " 拆分作者串，遵守花括号嵌套。
func SplitAuthors(raw string) []string {
	var out []string
	depth, start := 0, 0
	lower := strings.ToLower(raw)
	for i := 0; i < len(raw); i++ {
		switch raw[i] {
		case '{':
			depth++
		case '}':
			if depth > 0 {
				depth--
			}
		}
		if depth == 0 && i+5 <= len(raw) && lower[i:i+5] == " and " {
			if part := strings.TrimSpace(raw[start:i]); part != "" {
				out = append(out, part)
			}
			i += 4
			start = i + 1
		}
	}
	if part := strings.TrimSpace(raw[start:]); part != "" {
		out = append(out, part)
	}
	return out
}

// ParseAuthors 解析 BibTeX author 字段；姓名拆分是确定性的格式规则，不做身份推断。
func ParseAuthors(raw string) []Author {
	parts := SplitAuthors(strings.TrimSpace(raw))
	out := make([]Author, 0, len(parts))
	for _, part := range parts {
		name := strings.Trim(strings.TrimSpace(part), "{}")
		if name == "" {
			continue
		}
		if i := strings.Index(name, ","); i > 0 {
			out = append(out, Author{
				Family: unescapeBib(name[:i]),
				Given:  unescapeBib(strings.TrimSpace(name[i+1:])),
			})
			continue
		}
		fields := strings.Fields(name)
		if len(fields) > 1 {
			out = append(out, Author{
				Family: unescapeBib(fields[len(fields)-1]),
				Given:  unescapeBib(strings.Join(fields[:len(fields)-1], " ")),
			})
			continue
		}
		out = append(out, Author{Literal: unescapeBib(name)})
	}
	return out
}

// FormatAuthors 把结构化作者还原为 BibTeX author 字段。
func FormatAuthors(authors []Author) string {
	parts := make([]string, 0, len(authors))
	for _, a := range authors {
		switch {
		case a.Family != "" && a.Given != "":
			parts = append(parts, a.Family+", "+a.Given)
		case a.Family != "":
			parts = append(parts, a.Family)
		case a.Literal != "":
			parts = append(parts, a.Literal)
		}
	}
	return strings.Join(parts, " and ")
}

func unescapeBib(s string) string {
	replacer := strings.NewReplacer(`\{`, "{", `\}`, "}", `\&`, "&", `\%`, "%", `\_`, "_", `\#`, "#", `\$`, "$")
	return replacer.Replace(strings.TrimSpace(s))
}

// EscapeBibTeX 转义自由文本字段，供新建/修改条目写回 .bib。
func EscapeBibTeX(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if strings.ContainsRune(`\{}%&$#_^~`, r) {
			b.WriteByte('\\')
		}
		b.WriteRune(r)
	}
	return b.String()
}

// IdentityHash 用于查重候选：DOI > arXiv > title_norm + year + 第一作者。
// 只求确定性，不设唯一约束（预印本与正式版可并存）。
func IdentityHash(doi, arxivID, title string, year *int, authors []Author) string {
	doi = CleanDOI(doi)
	arxivID = CleanArxiv(arxivID)
	var basis string
	switch {
	case doi != "":
		basis = "doi:" + doi
	case arxivID != "":
		basis = "arxiv:" + strings.ToLower(arxivID)
	default:
		first := ""
		if len(authors) > 0 {
			first = authors[0].Family
			if first == "" {
				first = authors[0].Literal
			}
		}
		y := ""
		if year != nil {
			y = strconv.Itoa(*year)
		}
		basis = "title:" + NormalizeTitle(title) + "|" + y + "|" + NormalizeText(first)
	}
	return IdentityVersion + ":" + sha256Hex(basis)
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// HashOf 返回 "<version>:<sha256>" 形式的带版本哈希。
func HashOf(version, s string) string { return version + ":" + sha256Hex(s) }

// CanonicalJSON 输出键按字典序、无空白、UTF-8 的 JSON；
// 整数保持整数（json.Number），供 planToken 与 snapshotHash 使用。
func CanonicalJSON(v any) []byte {
	raw, err := json.Marshal(v)
	if err != nil {
		return []byte("null")
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.UseNumber()
	var parsed any
	if err := dec.Decode(&parsed); err != nil {
		return []byte("null")
	}
	var b strings.Builder
	writeCanonical(&b, parsed)
	return []byte(b.String())
}

func writeCanonical(b *strings.Builder, v any) {
	switch t := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(t))
		for k := range t {
			keys = append(keys, k)
		}
		sortStrings(keys)
		b.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				b.WriteByte(',')
			}
			keyJSON, _ := json.Marshal(k)
			b.Write(keyJSON)
			b.WriteByte(':')
			writeCanonical(b, t[k])
		}
		b.WriteByte('}')
	case []any:
		b.WriteByte('[')
		for i, item := range t {
			if i > 0 {
				b.WriteByte(',')
			}
			writeCanonical(b, item)
		}
		b.WriteByte(']')
	default:
		raw, _ := json.Marshal(v)
		b.Write(raw)
	}
}

func sortStrings(items []string) {
	for i := 1; i < len(items); i++ {
		for j := i; j > 0 && items[j] < items[j-1]; j-- {
			items[j], items[j-1] = items[j-1], items[j]
		}
	}
}
