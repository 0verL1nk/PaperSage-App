package citations

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/html"
)

type atomFeed struct {
	Entries []atomEntry `xml:"entry"`
}

type atomEntry struct {
	Title           string       `xml:"title"`
	Published       string       `xml:"published"`
	Authors         []atomAuthor `xml:"author"`
	DOI             string       `xml:"doi"`
	PrimaryCategory atomCategory `xml:"primary_category"`
}

type atomAuthor struct {
	Name string `xml:"name"`
}

type atomCategory struct {
	Term string `xml:"term,attr"`
}

func (s *Service) resolvearXiv(ctx context.Context, id string) (*Result, error) {
	// 持锁覆盖整个请求：arXiv 要求串行访问且间隔不低于 arxivInterval。
	arxivGate.Lock()
	defer arxivGate.Unlock()
	if wait := s.arxivInterval - time.Since(arxivGate.last); wait > 0 {
		timer := time.NewTimer(wait)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-ctx.Done():
			return nil, errMetadataUnavailable
		}
	}
	arxivGate.last = time.Now()

	result, err := s.resolveArxivAPI(ctx, id)
	if err == nil {
		return result, nil
	}
	if errors.Is(err, errCitationNotFound) {
		return nil, err
	}
	// export.arxiv.org 在部分机房/网络会被 Cloudflare 403 或超时；摘要页与 API 同源，
	// 用 citation_* meta 作为备份来源，避免 arXiv 导入整条不可用。
	slog.Warn("citations: arxiv api unavailable, falling back to abstract page", "id", id, "err", err)
	result, absErr := s.resolveArxivAbs(ctx, id)
	if absErr != nil {
		slog.Warn("citations: arxiv abstract page fallback failed", "id", id, "err", absErr)
	}
	return result, absErr
}

func (s *Service) resolveArxivAPI(ctx context.Context, id string) (*Result, error) {
	header := http.Header{}
	header.Set("Accept", "application/atom+xml")
	header.Set("User-Agent", userAgent(s.contactEmail))
	body, err := s.fetch(ctx, s.arxivBase+"/api/query?id_list="+url.QueryEscape(id), header)
	if err != nil {
		return nil, err
	}

	var feed atomFeed
	if err := xml.Unmarshal(body, &feed); err != nil {
		return nil, errMetadataUnavailable
	}
	if len(feed.Entries) == 0 {
		return nil, errCitationNotFound
	}
	entry := feed.Entries[0]
	title := strings.Join(strings.Fields(entry.Title), " ")
	authors := atomAuthors(entry.Authors)
	if title == "" || authors == "" {
		return nil, errCitationNotFound
	}
	return arxivResult(id, title, authors, entry.Published,
		strings.TrimSpace(entry.DOI), strings.TrimSpace(entry.PrimaryCategory.Term)), nil
}

// resolveArxivAbs 抓取 arxiv.org/abs/<id> 的 citation_* meta 作为 API 的备份来源。
// 摘要页偶发超时时重试一次；404 与解析失败不重试。
func (s *Service) resolveArxivAbs(ctx context.Context, id string) (*Result, error) {
	header := http.Header{}
	header.Set("Accept", "text/html,application/xhtml+xml")
	header.Set("User-Agent", userAgent(s.contactEmail))
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		if attempt > 0 {
			timer := time.NewTimer(300 * time.Millisecond)
			select {
			case <-timer.C:
			case <-ctx.Done():
				timer.Stop()
				return nil, errMetadataUnavailable
			}
		}
		body, err := s.fetch(ctx, s.arxivAbsBase+"/abs/"+id, header)
		if err != nil {
			if errors.Is(err, errCitationNotFound) || errors.Is(err, errTooManyLookups) {
				return nil, err
			}
			lastErr = err
			continue
		}
		page, err := parseArxivAbs(body)
		if err != nil {
			return nil, err
		}
		return arxivResult(id, page.title, strings.Join(page.authors, " and "), page.date, page.doi, page.primary), nil
	}
	return nil, lastErr
}

type arxivAbsPage struct {
	title   string
	authors []string
	date    string
	doi     string
	primary string
}

func parseArxivAbs(body []byte) (arxivAbsPage, error) {
	var page arxivAbsPage
	z := html.NewTokenizer(bytes.NewReader(body))
	inPrimary := false
	for {
		switch z.Next() {
		case html.ErrorToken:
			if !errors.Is(z.Err(), io.EOF) {
				return page, errMetadataUnavailable
			}
			if strings.TrimSpace(page.title) == "" || len(page.authors) == 0 {
				return page, errMetadataUnavailable
			}
			return page, nil
		case html.StartTagToken, html.SelfClosingTagToken:
			name, hasAttr := z.TagName()
			tag := strings.ToLower(string(name))
			attrs := map[string]string{}
			if hasAttr {
				for {
					key, value, more := z.TagAttr()
					attrs[strings.ToLower(string(key))] = string(value)
					if !more {
						break
					}
				}
			}
			if tag == "meta" {
				value := strings.TrimSpace(attrs["content"])
				switch strings.ToLower(attrs["name"]) {
				case "citation_title":
					if page.title == "" {
						page.title = html.UnescapeString(value)
					}
				case "citation_author":
					if value != "" {
						page.authors = append(page.authors, html.UnescapeString(value))
					}
				case "citation_date":
					if page.date == "" {
						page.date = value
					}
				case "citation_doi":
					if page.doi == "" {
						page.doi = value
					}
				}
			}
			if tag == "span" && strings.Contains(attrs["class"], "primary-subject") {
				inPrimary = true
			}
		case html.TextToken:
			if inPrimary {
				page.primary += strings.TrimSpace(string(z.Text()))
			}
		case html.EndTagToken:
			if name, _ := z.TagName(); strings.EqualFold(string(name), "span") {
				inPrimary = false
			}
		}
	}
}

func arxivResult(id, title, authors, published, doi, primary string) *Result {
	fields := map[string]string{
		"title":         title,
		"author":        authors,
		"eprint":        id,
		"archivePrefix": "arXiv",
		"url":           "https://arxiv.org/abs/" + id,
	}
	if year := arxivYear(published); year != "" {
		fields["year"] = year
	}
	if term := arxivCategory(primary); term != "" {
		fields["primaryClass"] = term
	}
	if doi = strings.TrimSpace(doi); doi != "" {
		fields["doi"] = doi
	}
	return &Result{
		Entry:    buildEntry("misc", fields),
		Warnings: missingWarnings(fields),
	}
}

// arxivCategory 兼容 API 的纯分类（cs.CL）与摘要页的「学科名 (分类)」两种写法。
func arxivCategory(raw string) string {
	raw = strings.TrimSpace(raw)
	if i := strings.LastIndex(raw, "("); i >= 0 {
		if j := strings.Index(raw[i+1:], ")"); j >= 0 {
			return strings.TrimSpace(raw[i+1 : i+1+j])
		}
	}
	return raw
}

func atomAuthors(authors []atomAuthor) string {
	names := make([]string, 0, len(authors))
	for _, author := range authors {
		if name := strings.TrimSpace(author.Name); name != "" {
			names = append(names, name)
		}
	}
	return strings.Join(names, " and ")
}

func arxivYear(published string) string {
	published = strings.TrimSpace(published)
	if len(published) < 4 || !isDigits(published[:4]) {
		return ""
	}
	return published[:4]
}
