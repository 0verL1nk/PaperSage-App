package references

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"unicode/utf8"
)

// BibEntry 是 .bib 中一条条目的解析结果。行号/字节区间用于删除确认与写回定位。
type BibEntry struct {
	Key      string            `json:"key"`
	Type     string            `json:"type"`
	Fields   map[string]string `json:"fields"`
	Raw      string            `json:"raw"`
	FilePath string            `json:"filePath,omitempty"`
	Line     int               `json:"line"`
	Start    int               `json:"-"`
	End      int               `json:"-"`
	Broken   bool              `json:"broken"`
}

var skippedBibTypes = map[string]bool{"string": true, "comment": true, "preamble": true}

func isBibSpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\r' || b == '\v' || b == '\f'
}

func isBibLetter(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

func isBibAlnum(b byte) bool {
	return isBibLetter(b) || (b >= '0' && b <= '9') || b == '_' || b == '-'
}

func lineAt(content string, index int) int {
	line := 1
	for i := 0; i < index && i < len(content); i++ {
		if content[i] == '\n' {
			line++
		}
	}
	return line
}

func matchBrace(content string, open, limit int) int {
	depth := 0
	for i := open; i < limit; i++ {
		switch content[i] {
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return i
			}
			if depth < 0 {
				return -1
			}
		}
	}
	return -1
}

func findQuoteEnd(content string, open, limit int) int {
	for i := open + 1; i < limit; i++ {
		if content[i] != '"' {
			continue
		}
		backslashes := 0
		for j := i - 1; j > open && content[j] == '\\'; j-- {
			backslashes++
		}
		if backslashes%2 == 0 {
			return i
		}
	}
	return -1
}

// parseEntryBody 与 frontend/src/lib/latex/bibtex.ts 的 parseEntryBody 语义一致：
// 容错优先，坏条目标 broken 而不是中断整份解析。
func parseEntryBody(content string, from, to int, unterminated bool) *BibEntry {
	broken := unterminated
	i := from
	for i < to && isBibSpace(content[i]) {
		i++
	}
	keyStart := i
	for i < to && content[i] != ',' {
		i++
	}
	key := strings.TrimSpace(content[keyStart:i])
	if key == "" || strings.ContainsAny(key, " \t\r\n{},") {
		return nil
	}
	entry := &BibEntry{Key: key, Fields: map[string]string{}, Broken: broken}
	if i >= to {
		return entry
	}
	i++
	for i < to {
		for i < to && (isBibSpace(content[i]) || content[i] == ',') {
			i++
		}
		if i >= to {
			break
		}
		nameStart := i
		for i < to && content[i] != '=' && content[i] != ',' && content[i] != '}' {
			i++
		}
		name := strings.ToLower(strings.TrimSpace(content[nameStart:i]))
		if i >= to || content[i] != '=' {
			entry.Broken = true
			if i < to && content[i] == ',' {
				i++
			}
			continue
		}
		i++
		if name == "" || !validFieldName(name) {
			entry.Broken = true
		}
		for i < to && isBibSpace(content[i]) {
			i++
		}
		value := ""
		if i < to && content[i] == '{' {
			close := matchBrace(content, i, to)
			if close < 0 {
				entry.Broken = true
				value = strings.TrimSpace(content[i+1 : to])
				i = to
			} else {
				value = content[i+1 : close]
				i = close + 1
			}
		} else if i < to && content[i] == '"' {
			close := findQuoteEnd(content, i, to)
			if close < 0 {
				entry.Broken = true
				value = strings.TrimSpace(content[i+1 : to])
				i = to
			} else {
				value = content[i+1 : close]
				i = close + 1
			}
		} else {
			start := i
			for i < to && content[i] != ',' {
				i++
			}
			value = strings.TrimSpace(content[start:i])
		}
		if name != "" {
			entry.Fields[name] = value
		}
		for i < to && content[i] != ',' {
			i++
		}
		if i < to {
			i++
		}
	}
	return entry
}

func validFieldName(name string) bool {
	if name == "" || !isBibLetter(name[0]) {
		return false
	}
	for i := 1; i < len(name); i++ {
		if !isBibAlnum(name[i]) {
			return false
		}
	}
	return true
}

// ParseBibEntries 扫描整份 .bib，返回可判定条目（跳过 @string/@comment/@preamble）。
func ParseBibEntries(filePath, content string) []BibEntry {
	entries := []BibEntry{}
	i := 0
	for i < len(content) {
		at := strings.IndexByte(content[i:], '@')
		if at < 0 {
			break
		}
		at += i
		j := at + 1
		for j < len(content) && isBibSpace(content[j]) {
			j++
		}
		typeStart := j
		if j >= len(content) || !isBibLetter(content[j]) {
			i = at + 1
			continue
		}
		for j < len(content) && isBibAlnum(content[j]) {
			j++
		}
		entryType := strings.ToLower(content[typeStart:j])
		for j < len(content) && isBibSpace(content[j]) {
			j++
		}
		if j >= len(content) || content[j] != '{' {
			i = at + 1
			continue
		}
		open := j
		close := matchBrace(content, open, len(content))
		if skippedBibTypes[entryType] {
			if close < 0 {
				break
			}
			i = close + 1
			continue
		}
		end := len(content)
		if close >= 0 {
			end = close + 1
		}
		bodyTo := len(content)
		if close >= 0 {
			bodyTo = close
		}
		if body := parseEntryBody(content, open+1, bodyTo, close < 0); body != nil {
			body.Type = entryType
			body.FilePath = filePath
			body.Raw = content[at:end]
			body.Line = lineAt(content, at)
			body.Start = at
			body.End = end
			entries = append(entries, *body)
		}
		i = end
	}
	return entries
}

// NormalizeBibTitle 与前端 normalizeBibTitle 对齐：去花括号与 LaTeX 命令、
// 小写、去标点、压缩空白。
func NormalizeBibTitle(title string) string {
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
			if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
				continue
			}
			skipCommand = false
		}
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == ' ' || r == '\t' || r == '\n' || r == '\r' {
			b.WriteRune(toLowerRune(r))
		}
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

func toLowerRune(r rune) rune {
	if r >= 'A' && r <= 'Z' {
		return r + ('a' - 'A')
	}
	return r
}

// BibEntryDOI 返回小写 DOI。
func BibEntryDOI(entry BibEntry) string {
	return CleanDOI(entry.Fields["doi"])
}

// BibEntryArxiv 与前端 bibEntryArxiv 对齐：eprint 优先，其次 arXiv DOI。
func BibEntryArxiv(entry BibEntry) string {
	if eprint := strings.TrimSpace(entry.Fields["eprint"]); eprint != "" {
		return CleanArxiv(eprint)
	}
	doi := BibEntryDOI(entry)
	if strings.HasPrefix(doi, "arxiv:") {
		return CleanArxiv(doi)
	}
	if strings.HasPrefix(doi, "10.48550/arxiv.") {
		return CleanArxiv(strings.TrimPrefix(doi, "10.48550/arxiv."))
	}
	return ""
}

// IsValidCiteKey 是 API 契约：只允许字母数字与 `._:-`，2–64 位。
func IsValidCiteKey(key string) bool {
	if len(key) < 2 || len(key) > 64 {
		return false
	}
	for i := 0; i < len(key); i++ {
		c := key[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
			c == '.' || c == '_' || c == ':' || c == '-' {
			continue
		}
		return false
	}
	return true
}

var bibFieldOrder = []string{
	"author", "title", "journal", "booktitle", "year", "volume", "number",
	"pages", "publisher", "doi", "url", "eprint", "archiveprefix", "primaryclass", "abstract",
}

func orderedFieldNames(fields map[string]string) []string {
	out := make([]string, 0, len(fields))
	seen := map[string]bool{}
	for _, name := range bibFieldOrder {
		if fields[name] != "" {
			out = append(out, name)
			seen[name] = true
		}
	}
	extras := make([]string, 0)
	for name, value := range fields {
		if value != "" && !seen[name] {
			extras = append(extras, name)
		}
	}
	sort.Strings(extras)
	return append(out, extras...)
}

// RenderEntry 按 bib-render-v1 的固定字段顺序渲染一条 .bib 文本。
// 字段值按原样写入（解析结果已是 BibTeX 形式；新建条目在写入前转义）。
func RenderEntry(entryType, key string, fields map[string]string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "@%s{%s,\n", entryType, key)
	names := orderedFieldNames(fields)
	for i, name := range names {
		fmt.Fprintf(&b, "  %s = {%s}", name, fields[name])
		if i < len(names)-1 {
			b.WriteByte(',')
		}
		b.WriteByte('\n')
	}
	b.WriteString("}\n")
	return b.String()
}

// EntryHash 是 F/D/B 共用的规范哈希：按 bib-render-v1 渲染后取 sha256。
// 大小写字段名、空白与条目顺序差异不会造成哈希差异。
func EntryHash(entryType, key string, fields map[string]string) string {
	normalized := make(map[string]string, len(fields))
	for name, value := range fields {
		normalized[strings.ToLower(strings.TrimSpace(name))] = value
	}
	return HashOf(BibRenderVersion, RenderEntry(strings.ToLower(entryType), key, normalized))
}

// BibEntryHash 返回文件条目的规范哈希。
func BibEntryHash(entry BibEntry) string {
	return EntryHash(entry.Type, entry.Key, entry.Fields)
}

// ParseHash 对整份解析结果做确定性指纹，用于 import 预览与 commit 比对。
func ParseHash(entries []BibEntry) string {
	type item struct {
		Key    string            `json:"key"`
		Type   string            `json:"type"`
		Fields map[string]string `json:"fields"`
	}
	items := make([]item, 0, len(entries))
	for _, e := range entries {
		items = append(items, item{Key: e.Key, Type: e.Type, Fields: e.Fields})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Key < items[j].Key })
	return HashOf(BibParserVersion, string(CanonicalJSON(items)))
}

// EntryToJSON 输出稳定 JSON（测试与 golden fixture 使用）。
func EntryToJSON(entries []BibEntry) string {
	type projection struct {
		Key    string            `json:"key"`
		Type   string            `json:"type"`
		Fields map[string]string `json:"fields"`
		Line   int               `json:"line"`
		Broken bool              `json:"broken"`
	}
	out := make([]projection, 0, len(entries))
	for _, e := range entries {
		out = append(out, projection{Key: e.Key, Type: e.Type, Fields: e.Fields, Line: e.Line, Broken: e.Broken})
	}
	raw, _ := json.MarshalIndent(out, "", "  ")
	return string(raw)
}

// utf8SafeEnd 把分片末端对齐到 UTF-8 字符边界（写回与分段共用）。
func utf8SafeEnd(text []byte, end int) int {
	for end < len(text) && !utf8.RuneStart(text[end]) {
		end++
	}
	return end
}
