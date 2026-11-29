package citations

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
)

// bibFieldOrder 是生成 .bib 时的固定字段顺序；未知字段按字母序排在后面。
var bibFieldOrder = []string{
	"author", "title", "journal", "booktitle", "year", "volume", "number",
	"pages", "publisher", "doi", "url", "eprint", "archivePrefix", "primaryClass",
}

// 这些字段是自由文本，必须转义 LaTeX 特殊字符；标识符/数值字段保持原样。
var bibEscapedFields = map[string]bool{
	"author": true, "title": true, "journal": true, "booktitle": true, "publisher": true,
}

var (
	bibSpecialChars  = `\{}%&$#_^~`
	titleWordPattern = regexp.MustCompile(`[A-Za-z][A-Za-z0-9]*`)
	citeKeyStopwords = map[string]bool{
		"a": true, "the": true, "of": true, "on": true, "in": true,
		"for": true, "and": true, "to": true, "with": true,
	}
)

func escapeBibTeX(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if strings.ContainsRune(bibSpecialChars, r) {
			b.WriteByte('\\')
		}
		b.WriteRune(r)
	}
	return b.String()
}

// renderBibTeX 输出可直接写入 .bib 的条目，以换行结尾。
// values 必须是已转义的字段（见 buildEntry），这里不再二次转义。
func renderBibTeX(entryType, key string, fields map[string]string) string {
	names := orderedFieldNames(fields)
	var b strings.Builder
	fmt.Fprintf(&b, "@%s{%s,\n", entryType, key)
	for i, name := range names {
		fmt.Fprintf(&b, "  %s = {%s}", name, fields[name])
		if i < len(names)-1 {
			b.WriteString(",")
		}
		b.WriteString("\n")
	}
	b.WriteString("}\n")
	return b.String()
}

func orderedFieldNames(fields map[string]string) []string {
	out := make([]string, 0, len(fields))
	seen := make(map[string]bool, len(fields))
	for _, name := range bibFieldOrder {
		if fields[name] != "" {
			out = append(out, name)
			seen[name] = true
		}
	}
	var extras []string
	for name, value := range fields {
		if value != "" && !seen[name] {
			extras = append(extras, name)
		}
	}
	sort.Strings(extras)
	return append(out, extras...)
}

// citeKey 生成 <family><year><titleword>，只保留 [a-z0-9]。
func citeKey(fields map[string]string) string {
	family := ""
	if author := fields["author"]; author != "" {
		first := strings.Split(author, " and ")[0]
		if i := strings.Index(first, ","); i > 0 {
			first = first[:i] // Crossref: "Family, Given"
		} else if parts := strings.Fields(first); len(parts) > 1 {
			first = parts[len(parts)-1] // arXiv: "Given Family"
		}
		if family = asciiLowerAlnum(first); family == "" {
			family = "ref"
		}
	} else {
		family = "ref"
	}

	year := "nd"
	if y := fields["year"]; len(y) == 4 && isDigits(y) {
		year = y
	}

	return family + year + titleWord(fields["title"])
}

func titleWord(title string) string {
	for _, word := range titleWordPattern.FindAllString(strings.ToLower(title), -1) {
		if len(word) >= 4 && !citeKeyStopwords[word] {
			return word
		}
	}
	return ""
}

func asciiLowerAlnum(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range strings.ToLower(s) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func isDigits(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return s != ""
}
