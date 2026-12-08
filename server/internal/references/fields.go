package references

import (
	"encoding/json"
	"strconv"
	"strings"

	"gorm.io/datatypes"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// fields_json 保存 .bib 的原始字段值（未反转义），结构化列是它的确定性投影。
// 这样「文件条目哈希 F」与「DB 同步哈希 D」用同一个 EntryHash 计算，导入后
// 立即相等；展示时才反转义。反过来（存展示值、渲染时再转义）会让首轮同步
// 就误判为双方都改过。

func decodeStringMap(raw datatypes.JSON) map[string]string {
	out := map[string]string{}
	if len(raw) == 0 {
		return out
	}
	_ = json.Unmarshal(raw, &out)
	for name, value := range out {
		if strings.TrimSpace(value) == "" {
			delete(out, name)
		}
	}
	return out
}

func decodeAuthors(raw datatypes.JSON) []Author {
	out := []Author{}
	if len(raw) == 0 {
		return out
	}
	_ = json.Unmarshal(raw, &out)
	return out
}

func encodeJSON(v any) datatypes.JSON {
	raw, err := json.Marshal(v)
	if err != nil {
		return datatypes.JSON([]byte("{}"))
	}
	return datatypes.JSON(raw)
}

// cleanFields 统一字段名大小写并丢弃空值；空值不参与渲染与哈希。
func cleanFields(fields map[string]string) map[string]string {
	out := make(map[string]string, len(fields))
	for name, value := range fields {
		name = strings.ToLower(strings.TrimSpace(name))
		if !validFieldName(name) {
			continue
		}
		if strings.TrimSpace(value) == "" {
			continue
		}
		out[name] = value
	}
	return out
}

// referenceFields 返回该行对应的 BibTeX 字段（副本，调用方可安全修改）。
func referenceFields(ref *store.ProjectReference) map[string]string {
	return decodeStringMap(ref.FieldsJSON)
}

// applyReferenceFields 用字段集合重算全部结构化投影列与哈希。
// 所有写入路径（新建/导入/同步/PATCH）都必须经由此函数，避免出现
// 「字段变了但 title_norm / identity_hash 没跟上」的半状态。
func applyReferenceFields(ref *store.ProjectReference, entryType, citeKey string, fields map[string]string) {
	entryType = strings.ToLower(strings.TrimSpace(entryType))
	if entryType == "" {
		entryType = "article"
	}
	fields = cleanFields(fields)

	ref.CiteKey = citeKey
	ref.EntryType = entryType
	ref.FieldsJSON = encodeJSON(fields)

	ref.Title = truncate(unescapeBib(fields["title"]), 500)
	ref.TitleNorm = truncate(NormalizeTitle(ref.Title), 500)
	authors := ParseAuthors(fields["author"])
	ref.AuthorsJSON = encodeJSON(authors)
	ref.Year = parseYear(fields["year"])
	ref.Venue = truncate(unescapeBib(firstNonEmpty(fields["journal"], fields["booktitle"], fields["publisher"])), 300)

	doi := CleanDOI(fields["doi"])
	if doi == "" {
		ref.DOI = nil
	} else {
		ref.DOI = &doi
	}
	arxivID := CleanArxiv(BibEntryArxiv(BibEntry{Fields: fields}))
	if arxivID == "" {
		ref.ArxivID = nil
	} else {
		ref.ArxivID = &arxivID
	}
	if abstract, ok := fields["abstract"]; ok {
		value := unescapeBib(abstract)
		ref.Abstract = &value
	} else {
		ref.Abstract = nil
	}

	ref.IdentityHash = IdentityHash(doi, arxivID, ref.Title, ref.Year, authors)
	ref.SyncHash = EntryHash(entryType, citeKey, fields)
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

// parseYear 只接受 1000–9999 的纯数字年份；解析不出就留空，不自造。
func parseYear(raw string) *int {
	digits := make([]rune, 0, 4)
	for _, r := range strings.TrimSpace(raw) {
		if r >= '0' && r <= '9' {
			digits = append(digits, r)
			if len(digits) == 4 {
				break
			}
			continue
		}
		break
	}
	if len(digits) != 4 {
		return nil
	}
	year, err := strconv.Atoi(string(digits))
	if err != nil || year < 1000 || year > 9999 {
		return nil
	}
	return &year
}

func truncate(s string, limit int) string {
	runes := []rune(s)
	if len(runes) <= limit {
		return s
	}
	return string(runes[:limit])
}

// entryFromReference 还原用于渲染与同步判定的 .bib 条目。
func entryFromReference(ref *store.ProjectReference) BibEntry {
	return BibEntry{
		Key:    ref.CiteKey,
		Type:   ref.EntryType,
		Fields: referenceFields(ref),
	}
}

// renderReference 输出该行的 .bib 文本（详情页与写盘共用同一渲染）。
func renderReference(ref *store.ProjectReference) string {
	return RenderEntry(ref.EntryType, ref.CiteKey, referenceFields(ref))
}
