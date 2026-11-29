package citations

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/0verL1nk/GraduateProject/server/internal/netguard"
)

// 元数据错误分类：handler 据此映射 400 / 404 / 502。
var (
	ErrInvalidIdentifier   = errors.New("invalid citation identifier")
	ErrMetadataNotFound    = errors.New("citation metadata not found")
	ErrMetadataUnavailable = errors.New("citation metadata unavailable")
)

const (
	maxMetadataResponse = 2 << 20 // 2MB
	defaultCacheEntries = 256
	metadataCacheTTL    = 10 * time.Minute
	arxivMinInterval    = 3 * time.Second
	maxRedirects        = 2
)

// IdentifierKind 是标识符类型。
type IdentifierKind string

const (
	IdentifierDOI   IdentifierKind = "doi"
	IdentifierArxiv IdentifierKind = "arxiv"
)

// Identifier 是规范化后的 DOI / arXiv 标识符。
type Identifier struct {
	Kind  IdentifierKind
	Value string // DOI 保留原大小写；arXiv 保留版本号
}

// CacheKey 是去重与缓存使用的规范键（DOI 小写、arXiv 去版本号）。
func (id Identifier) CacheKey() string {
	if id.Kind == IdentifierDOI {
		return "doi:" + strings.ToLower(id.Value)
	}
	return "arxiv:" + arxivBaseID(id.Value)
}

var (
	doiPattern       = regexp.MustCompile(`^10\.\d{4,9}/[-._;()/:A-Za-z0-9]+$`)
	arxivNewPattern  = regexp.MustCompile(`^\d{4}\.\d{4,5}(v\d+)?$`)
	arxivOldPattern  = regexp.MustCompile(`^[a-z\-]+(\.[A-Za-z\-]+)?/\d{7}(v\d+)?$`)
	arxivVersionTail = regexp.MustCompile(`v\d+$`)
)

// ParseIdentifier 严格校验 DOI / arXiv 输入；不接受任意 URL（从入口消除 SSRF）。
func ParseIdentifier(raw string) (Identifier, error) {
	value := strings.TrimSpace(raw)
	if value == "" || len(value) > 300 {
		return Identifier{}, fmt.Errorf("%w: 标识符为空或过长", ErrInvalidIdentifier)
	}
	lower := strings.ToLower(value)
	for _, prefix := range []string{"https://doi.org/", "http://doi.org/", "https://dx.doi.org/", "http://dx.doi.org/", "doi:"} {
		if strings.HasPrefix(lower, prefix) {
			value = strings.TrimSpace(value[len(prefix):])
			lower = strings.ToLower(value)
			break
		}
	}
	if strings.HasPrefix(lower, "10.") {
		if !doiPattern.MatchString(value) {
			return Identifier{}, fmt.Errorf("%w: DOI 格式不正确", ErrInvalidIdentifier)
		}
		return Identifier{Kind: IdentifierDOI, Value: value}, nil
	}

	for _, prefix := range []string{"https://arxiv.org/abs/", "http://arxiv.org/abs/", "arxiv:"} {
		if strings.HasPrefix(lower, prefix) {
			value = strings.TrimSpace(value[len(prefix):])
			break
		}
	}
	value = strings.TrimSuffix(value, ".pdf")
	value = strings.TrimSpace(value)
	if arxivNewPattern.MatchString(value) || arxivOldPattern.MatchString(value) {
		return Identifier{Kind: IdentifierArxiv, Value: value}, nil
	}
	return Identifier{}, fmt.Errorf("%w: 请输入 DOI（如 10.1000/xyz）或 arXiv ID（如 2301.12345）", ErrInvalidIdentifier)
}

func arxivBaseID(value string) string {
	return arxivVersionTail.ReplaceAllString(strings.TrimSpace(value), "")
}

// Metadata 是从权威接口解析出的文献元数据。
type Metadata struct {
	Source       string
	DOI          string
	ArxivID      string
	EntryType    string
	Title        string
	Authors      []string // "Family, Given"
	Year         string
	Venue        string
	Volume       string
	Number       string
	Pages        string
	Publisher    string
	URL          string
	JournalRef   string
	PrimaryClass string
}

// ToEntry 生成确定性排序的 BibTeX 条目。
func (m *Metadata) ToEntry(key string) BibEntry {
	entry := BibEntry{Type: m.EntryType, Key: key}
	set := func(name, value string) {
		if strings.TrimSpace(value) != "" {
			entry.SetField(name, value)
		}
	}
	set("author", EscapeBibValue(strings.Join(m.Authors, " and ")))
	set("title", EscapeBibValue(m.Title))
	switch m.EntryType {
	case "article":
		set("journal", EscapeBibValue(m.Venue))
		set("year", m.Year)
		set("volume", m.Volume)
		set("number", m.Number)
		set("pages", m.Pages)
		set("publisher", EscapeBibValue(m.Publisher))
	case "inproceedings", "incollection":
		set("booktitle", EscapeBibValue(m.Venue))
		set("year", m.Year)
		set("pages", m.Pages)
		set("publisher", EscapeBibValue(m.Publisher))
	case "book":
		set("year", m.Year)
		set("publisher", EscapeBibValue(m.Publisher))
	case "phdthesis":
		set("year", m.Year)
		set("school", EscapeBibValue(m.Publisher))
	case "techreport":
		set("year", m.Year)
		set("institution", EscapeBibValue(m.Publisher))
		set("number", m.Number)
	default:
		set("year", m.Year)
		set("howpublished", EscapeBibValue(m.Venue))
	}
	if m.ArxivID != "" {
		set("eprint", arxivBaseID(m.ArxivID))
		set("archivePrefix", "arXiv")
		set("primaryClass", m.PrimaryClass)
	}
	set("doi", m.DOI)
	set("url", m.URL)
	return entry
}

// Resolver 解析标识符为元数据。
type Resolver interface {
	Resolve(ctx context.Context, id Identifier) (*Metadata, error)
}

// ResolverConfig 是 HTTP 解析器配置。
type ResolverConfig struct {
	CrossrefBase string
	ArxivBase    string
	ContactEmail string
	Timeout      time.Duration
	AllowPrivate bool
}

// HTTPResolver 只访问固定的 Crossref / arXiv 域名，并复用 netguard 拨号期校验。
type HTTPResolver struct {
	crossrefBase string
	arxivBase    string
	contactEmail string
	client       *http.Client
	cache        *metadataCache

	arxivMu          sync.Mutex
	arxivLast        time.Time
	arxivMinInterval time.Duration
	now              func() time.Time
}

// NewHTTPResolver 校验 base URL 并构造解析器。
func NewHTTPResolver(cfg ResolverConfig) (*HTTPResolver, error) {
	crossref, err := validateMetadataBase(cfg.CrossrefBase, cfg.AllowPrivate)
	if err != nil {
		return nil, fmt.Errorf("CROSSREF_API_BASE: %w", err)
	}
	arxiv, err := validateMetadataBase(cfg.ArxivBase, cfg.AllowPrivate)
	if err != nil {
		return nil, fmt.Errorf("ARXIV_API_BASE: %w", err)
	}
	timeout := cfg.Timeout
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	return &HTTPResolver{
		crossrefBase:     crossref,
		arxivBase:        arxiv,
		contactEmail:     strings.TrimSpace(cfg.ContactEmail),
		client:           newMetadataClient(timeout, cfg.AllowPrivate),
		cache:            newMetadataCache(metadataCacheTTL, defaultCacheEntries),
		arxivMinInterval: arxivMinInterval,
		now:              time.Now,
	}, nil
}

func validateMetadataBase(raw string, allowPrivate bool) (string, error) {
	base, err := netguard.ValidateBaseURL(raw, allowPrivate)
	if err != nil {
		return "", err
	}
	u, err := url.Parse(base)
	if err != nil || u.Host == "" {
		return "", errors.New("must be a valid URL")
	}
	if !allowPrivate && u.Scheme != "https" {
		return "", errors.New("must use https")
	}
	return base, nil
}

func newMetadataClient(timeout time.Duration, allowPrivate bool) *http.Client {
	dialer := &net.Dialer{Timeout: timeout, Control: netguard.Control(allowPrivate)}
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           dialer.DialContext,
		TLSHandshakeTimeout:   timeout,
		ResponseHeaderTimeout: timeout,
		MaxIdleConns:          8,
		IdleConnTimeout:       90 * time.Second,
	}
	return &http.Client{
		Transport: transport,
		Timeout:   timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxRedirects {
				return errors.New("too many redirects")
			}
			if !allowPrivate && req.URL.Scheme != "https" {
				return errors.New("redirect must use https")
			}
			return nil
		},
	}
}

// Resolve 解析标识符；进程内 TTL 缓存让「预览 → 提交」只请求上游一次。
func (r *HTTPResolver) Resolve(ctx context.Context, id Identifier) (*Metadata, error) {
	key := id.CacheKey()
	if cached := r.cache.get(key); cached != nil {
		return cached, nil
	}
	var (
		meta *Metadata
		err  error
	)
	switch id.Kind {
	case IdentifierDOI:
		meta, err = r.fetchCrossref(ctx, id.Value)
	case IdentifierArxiv:
		meta, err = r.fetchArxiv(ctx, id.Value)
	default:
		return nil, fmt.Errorf("%w: 不支持的标识符类型", ErrInvalidIdentifier)
	}
	if err != nil {
		return nil, err
	}
	r.cache.put(key, meta)
	return meta, nil
}

func (r *HTTPResolver) doJSON(ctx context.Context, endpoint string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrMetadataUnavailable, err)
	}
	req.Header.Set("Accept", "application/json")
	r.setUserAgent(req)
	resp, err := r.client.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrMetadataUnavailable, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusNotFound {
		return ErrMetadataNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("%w: HTTP %d", ErrMetadataUnavailable, resp.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxMetadataResponse)).Decode(out); err != nil {
		return fmt.Errorf("%w: 响应无法解析", ErrMetadataUnavailable)
	}
	return nil
}

func (r *HTTPResolver) setUserAgent(req *http.Request) {
	agent := "PaperSage/1.0 (citation import)"
	if r.contactEmail != "" {
		agent += " mailto:" + r.contactEmail
	}
	req.Header.Set("User-Agent", agent)
}

type crossrefResponse struct {
	Message struct {
		DOI            string   `json:"DOI"`
		Title          []string `json:"title"`
		ContainerTitle []string `json:"container-title"`
		Volume         string   `json:"volume"`
		Issue          string   `json:"issue"`
		Page           string   `json:"page"`
		Publisher      string   `json:"publisher"`
		Type           string   `json:"type"`
		URL            string   `json:"URL"`
		Author         []struct {
			Family string `json:"family"`
			Given  string `json:"given"`
			Name   string `json:"name"`
		} `json:"author"`
		Issued struct {
			DateParts [][]int `json:"date-parts"`
		} `json:"issued"`
		PublishedPrint struct {
			DateParts [][]int `json:"date-parts"`
		} `json:"published-print"`
		PublishedOnline struct {
			DateParts [][]int `json:"date-parts"`
		} `json:"published-online"`
		Event struct {
			Name string `json:"name"`
		} `json:"event"`
	} `json:"message"`
}

func (r *HTTPResolver) fetchCrossref(ctx context.Context, doi string) (*Metadata, error) {
	endpoint := r.crossrefBase + "/works/" + url.PathEscape(doi)
	var resp crossrefResponse
	if err := r.doJSON(ctx, endpoint, &resp); err != nil {
		return nil, err
	}
	msg := resp.Message
	if msg.DOI == "" && len(msg.Title) == 0 {
		return nil, ErrMetadataNotFound
	}
	meta := &Metadata{
		Source:    "crossref",
		DOI:       firstNonEmpty(msg.DOI, doi),
		Title:     StripMarkup(firstString(msg.Title)),
		Year:      crossrefYear(msg.Issued.DateParts, msg.PublishedPrint.DateParts, msg.PublishedOnline.DateParts),
		Venue:     StripMarkup(firstString(msg.ContainerTitle)),
		Volume:    msg.Volume,
		Number:    msg.Issue,
		Pages:     strings.TrimSpace(msg.Page),
		Publisher: StripMarkup(msg.Publisher),
		URL:       msg.URL,
	}
	if meta.Venue == "" {
		meta.Venue = StripMarkup(msg.Event.Name)
	}
	for _, author := range msg.Author {
		switch {
		case author.Family != "":
			if author.Given != "" {
				meta.Authors = append(meta.Authors, author.Family+", "+author.Given)
			} else {
				meta.Authors = append(meta.Authors, author.Family)
			}
		case author.Name != "":
			meta.Authors = append(meta.Authors, author.Name)
		}
	}
	meta.EntryType = crossrefEntryType(msg.Type)
	return meta, nil
}

func crossrefEntryType(raw string) string {
	switch strings.ToLower(raw) {
	case "journal-article":
		return "article"
	case "proceedings-article":
		return "inproceedings"
	case "book":
		return "book"
	case "book-chapter":
		return "incollection"
	case "dissertation":
		return "phdthesis"
	case "report":
		return "techreport"
	default:
		return "misc"
	}
}

func crossrefYear(groups ...[][]int) string {
	for _, parts := range groups {
		if len(parts) > 0 && len(parts[0]) > 0 && parts[0][0] > 0 {
			return fmt.Sprintf("%d", parts[0][0])
		}
	}
	return ""
}

func firstString(values []string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

type arxivFeed struct {
	TotalResults int `xml:"totalResults"`
	Entries      []struct {
		ID      string `xml:"id"`
		Title   string `xml:"title"`
		Authors []struct {
			Name string `xml:"name"`
		} `xml:"author"`
		Published string `xml:"published"`
		DOI       string `xml:"doi"`
		Journal   string `xml:"journal_ref"`
		Primary   struct {
			Term string `xml:"term,attr"`
		} `xml:"primary_category"`
	} `xml:"entry"`
}

func (r *HTTPResolver) fetchArxiv(ctx context.Context, id string) (*Metadata, error) {
	if err := r.waitArxivSlot(ctx); err != nil {
		return nil, err
	}
	endpoint := r.arxivBase + "/api/query?id_list=" + url.QueryEscape(id)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrMetadataUnavailable, err)
	}
	req.Header.Set("Accept", "application/atom+xml")
	r.setUserAgent(req)
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrMetadataUnavailable, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusNotFound {
		return nil, ErrMetadataNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("%w: HTTP %d", ErrMetadataUnavailable, resp.StatusCode)
	}
	var feed arxivFeed
	if err := xml.NewDecoder(io.LimitReader(resp.Body, maxMetadataResponse)).Decode(&feed); err != nil {
		return nil, fmt.Errorf("%w: 响应无法解析", ErrMetadataUnavailable)
	}
	if feed.TotalResults == 0 || len(feed.Entries) == 0 {
		return nil, ErrMetadataNotFound
	}
	item := feed.Entries[0]
	meta := &Metadata{
		Source:       "arxiv",
		ArxivID:      arxivBaseID(id),
		Title:        StripMarkup(strings.Join(strings.Fields(item.Title), " ")),
		JournalRef:   strings.TrimSpace(item.Journal),
		PrimaryClass: item.Primary.Term,
		DOI:          strings.TrimSpace(item.DOI),
		URL:          "https://arxiv.org/abs/" + arxivBaseID(id),
		EntryType:    "misc",
	}
	if meta.Title == "" {
		return nil, ErrMetadataNotFound
	}
	if len(item.Published) >= 4 {
		meta.Year = item.Published[:4]
	}
	for _, author := range item.Authors {
		meta.Authors = append(meta.Authors, formatArxivAuthor(author.Name))
	}
	if meta.JournalRef != "" {
		meta.EntryType = "article"
		meta.Venue = meta.JournalRef
	}
	return meta, nil
}

// waitArxivSlot 保证 arXiv 请求之间至少间隔 arxivMinInterval（其 API 使用条款）。
func (r *HTTPResolver) waitArxivSlot(ctx context.Context) error {
	r.arxivMu.Lock()
	defer r.arxivMu.Unlock()
	if r.arxivMinInterval <= 0 || r.arxivLast.IsZero() {
		r.arxivLast = r.now()
		return nil
	}
	wait := r.arxivMinInterval - r.now().Sub(r.arxivLast)
	if wait <= 0 {
		r.arxivLast = r.now()
		return nil
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		r.arxivLast = r.now()
		return nil
	}
}

// formatArxivAuthor 把 "San Zhang" 转成 "Zhang, San"；已是逗号形式时原样保留。
func formatArxivAuthor(name string) string {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" || strings.Contains(name, ",") {
		return name
	}
	fields := strings.Fields(name)
	if len(fields) == 1 {
		return name
	}
	family := fields[len(fields)-1]
	return family + ", " + strings.Join(fields[:len(fields)-1], " ")
}

// ── TTL 缓存 ──

type metadataCache struct {
	mu      sync.Mutex
	entries map[string]metadataCacheEntry
	ttl     time.Duration
	max     int
	now     func() time.Time
}

type metadataCacheEntry struct {
	value  *Metadata
	expiry time.Time
}

func newMetadataCache(ttl time.Duration, max int) *metadataCache {
	return &metadataCache{entries: map[string]metadataCacheEntry{}, ttl: ttl, max: max, now: time.Now}
}

func (c *metadataCache) get(key string) *Metadata {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok {
		return nil
	}
	if c.now().After(entry.expiry) {
		delete(c.entries, key)
		return nil
	}
	return entry.value
}

func (c *metadataCache) put(key string, value *Metadata) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.entries) >= c.max {
		now := c.now()
		for k, entry := range c.entries {
			if now.After(entry.expiry) {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= c.max {
			for k := range c.entries {
				delete(c.entries, k)
				break
			}
		}
	}
	c.entries[key] = metadataCacheEntry{value: value, expiry: c.now().Add(c.ttl)}
}
