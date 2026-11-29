package citations

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// Crossref type → BibTeX entry type。
var crossrefEntryTypes = map[string]string{
	"journal-article":     "article",
	"proceedings-article": "inproceedings",
	"book":                "book",
	"book-chapter":        "incollection",
	"dissertation":        "phdthesis",
	"report":              "techreport",
	"posted-content":      "misc",
}

type crossrefWork struct {
	Message crossrefMessage `json:"message"`
}

type crossrefMessage struct {
	Type           string           `json:"type"`
	Title          []string         `json:"title"`
	ContainerTitle []string         `json:"container-title"`
	Author         []crossrefAuthor `json:"author"`
	Issued         crossrefDate     `json:"issued"`
	Volume         string           `json:"volume"`
	Issue          string           `json:"issue"`
	Page           string           `json:"page"`
	Publisher      string           `json:"publisher"`
	DOI            string           `json:"DOI"`
	URL            string           `json:"URL"`
}

type crossrefAuthor struct {
	Family string `json:"family"`
	Given  string `json:"given"`
	Name   string `json:"name"`
}

type crossrefDate struct {
	DateParts [][]int `json:"date-parts"`
}

func (s *Service) resolveDOI(ctx context.Context, doi string) (*Result, error) {
	rawURL := s.crossrefBase + "/works/" + url.PathEscape(doi)
	if s.contactEmail != "" {
		rawURL += "?mailto=" + url.QueryEscape(s.contactEmail)
	}
	header := http.Header{}
	header.Set("Accept", "application/json")
	header.Set("User-Agent", userAgent(s.contactEmail))
	body, err := s.fetch(ctx, rawURL, header)
	if err != nil {
		return nil, err
	}

	var work crossrefWork
	if err := json.Unmarshal(body, &work); err != nil {
		return nil, errMetadataUnavailable
	}
	message := work.Message
	title := ""
	if len(message.Title) > 0 {
		title = strings.TrimSpace(message.Title[0])
	}
	if title == "" {
		return nil, errCitationNotFound
	}

	entryType := crossrefEntryTypes[message.Type]
	if entryType == "" {
		entryType = "misc"
	}
	fields := map[string]string{"title": title}
	if authors := crossrefAuthors(message.Author); authors != "" {
		fields["author"] = authors
	}
	if container := firstValue(message.ContainerTitle); container != "" {
		switch entryType {
		case "article":
			fields["journal"] = container
		case "inproceedings", "incollection":
			fields["booktitle"] = container
		}
	}
	if year := crossrefYear(message.Issued); year != "" {
		fields["year"] = year
	}
	if message.Volume != "" {
		fields["volume"] = message.Volume
	}
	if message.Issue != "" {
		fields["number"] = message.Issue
	}
	if message.Page != "" {
		fields["pages"] = message.Page
	}
	if message.Publisher != "" {
		fields["publisher"] = message.Publisher
	}
	if message.DOI != "" {
		fields["doi"] = strings.ToLower(message.DOI)
	}
	if message.URL != "" {
		fields["url"] = message.URL
	}
	return &Result{
		Entry:    buildEntry(entryType, fields),
		Warnings: missingWarnings(fields),
	}, nil
}

func crossrefAuthors(authors []crossrefAuthor) string {
	out := make([]string, 0, len(authors))
	for _, author := range authors {
		family := strings.TrimSpace(author.Family)
		given := strings.TrimSpace(author.Given)
		name := strings.TrimSpace(author.Name)
		switch {
		case family != "" && given != "":
			out = append(out, family+", "+given)
		case family != "":
			out = append(out, family)
		case name != "":
			out = append(out, name)
		}
	}
	return strings.Join(out, " and ")
}

func crossrefYear(date crossrefDate) string {
	if len(date.DateParts) == 0 || len(date.DateParts[0]) == 0 || date.DateParts[0][0] <= 0 {
		return ""
	}
	return strconv.Itoa(date.DateParts[0][0])
}

func firstValue(values []string) string {
	if len(values) == 0 {
		return ""
	}
	return strings.TrimSpace(values[0])
}
