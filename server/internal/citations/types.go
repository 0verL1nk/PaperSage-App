package citations

// Result 是对 /citations/resolve 的响应数据。
type Result struct {
	Kind     string   `json:"kind"`
	Value    string   `json:"value"`
	Entry    Entry    `json:"entry"`
	Warnings []string `json:"warnings"`
}

// Entry 是可写入 .bib 的条目；Fields 中 doi/url/eprint 等标识字段保持原样，
// author/title/journal/booktitle/publisher 已做 BibTeX 转义。
type Entry struct {
	Type   string            `json:"type"`
	Key    string            `json:"key"`
	Fields map[string]string `json:"fields"`
	BibTeX string            `json:"bibtex"`
}

// buildEntry 用原始元数据生成 citekey，再统一转义文本字段。
// 前端「合并只补空字段」直接复用 Fields，所以这里必须是可写盘的转义值。
func buildEntry(entryType string, raw map[string]string) Entry {
	key := citeKey(raw)
	fields := make(map[string]string, len(raw))
	for name, value := range raw {
		if bibEscapedFields[name] {
			value = escapeBibTeX(value)
		}
		fields[name] = value
	}
	return Entry{
		Type:   entryType,
		Key:    key,
		Fields: fields,
		BibTeX: renderBibTeX(entryType, key, fields),
	}
}

// missingWarnings 只报告缺失，不猜测值。
func missingWarnings(fields map[string]string) []string {
	warnings := []string{}
	if fields["author"] == "" {
		warnings = append(warnings, "missing author")
	}
	if fields["year"] == "" {
		warnings = append(warnings, "missing year")
	}
	return warnings
}
