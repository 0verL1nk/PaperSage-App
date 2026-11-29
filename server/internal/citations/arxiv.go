package citations

import (
	"context"
	"encoding/xml"
	"net/http"
	"net/url"
	"strings"
	"time"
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

	fields := map[string]string{
		"title":         title,
		"author":        authors,
		"eprint":        id,
		"archivePrefix": "arXiv",
		"url":           "https://arxiv.org/abs/" + id,
	}
	if year := arxivYear(entry.Published); year != "" {
		fields["year"] = year
	}
	if term := strings.TrimSpace(entry.PrimaryCategory.Term); term != "" {
		fields["primaryClass"] = term
	}
	if doi := strings.TrimSpace(entry.DOI); doi != "" {
		fields["doi"] = doi
	}
	return &Result{
		Entry:    buildEntry("misc", fields),
		Warnings: missingWarnings(fields),
	}, nil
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
