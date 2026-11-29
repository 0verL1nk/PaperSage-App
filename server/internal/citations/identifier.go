package citations

import (
	"regexp"
	"strings"

	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
)

// Identifier 是规范化后的引用标识。arXiv 的 Value 不含版本后缀。
type Identifier struct {
	Kind  string // "doi" | "arxiv"
	Value string
}

var (
	doiPattern       = regexp.MustCompile(`^10\.\d{4,9}/[-._;()/:A-Za-z0-9]+$`)
	arxivNewPattern  = regexp.MustCompile(`^\d{4}\.\d{4,5}(v\d+)?$`)
	arxivOldPattern  = regexp.MustCompile(`^[a-z-]+(\.[A-Z]{2})?/\d{7}(v\d+)?$`)
	arxivVersionTail = regexp.MustCompile(`v\d+$`)
)

// identifierPrefixes 是用户粘贴时常见的前缀，按长度从长到短匹配。
var identifierPrefixes = []string{
	"https://doi.org/",
	"http://dx.doi.org/",
	"doi:",
	"arxiv:",
	"abs/",
}

// ParseIdentifier 去除常见前缀并分类；无法识别时返回 400。
func ParseIdentifier(raw string) (Identifier, error) {
	v := strings.TrimSpace(raw)
	lower := strings.ToLower(v)
	for _, prefix := range identifierPrefixes {
		if strings.HasPrefix(lower, prefix) {
			v = strings.TrimSpace(v[len(prefix):])
			break
		}
	}
	if strings.HasSuffix(strings.ToLower(v), ".pdf") {
		v = strings.TrimSpace(v[:len(v)-len(".pdf")])
	}
	switch {
	case doiPattern.MatchString(v):
		return Identifier{Kind: "doi", Value: v}, nil
	case arxivNewPattern.MatchString(v), arxivOldPattern.MatchString(v):
		return Identifier{Kind: "arxiv", Value: arxivVersionTail.ReplaceAllString(v, "")}, nil
	default:
		return Identifier{}, httpapi.BadRequest("Invalid citation identifier")
	}
}

// CacheKey 是缓存键：DOI 大小写不敏感，arXiv 不含版本。
func (id Identifier) CacheKey() string {
	if id.Kind == "doi" {
		return "doi:" + strings.ToLower(id.Value)
	}
	return "arxiv:" + id.Value
}
