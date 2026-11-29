package citations

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestResolveDOIMappingAndBibTeX(t *testing.T) {
	server := newFixtureServer(t, bodyHandler("application/json", testCrossrefWork))
	service := newTestService(t, server.URL)

	result, err := service.Resolve(context.Background(), "user-1", "10.1000/xyz123")
	require.NoError(t, err)

	assert.Equal(t, "doi", result.Kind)
	assert.Equal(t, "10.1000/xyz123", result.Value)
	assert.Equal(t, "article", result.Entry.Type)
	assert.Equal(t, "zhang2023large", result.Entry.Key)
	assert.Equal(t, []string{}, result.Warnings)
	assert.Equal(t, map[string]string{
		"author":    "Zhang, San and Li, Si",
		"title":     "A Large Study of Things",
		"journal":   "Journal of Testing",
		"year":      "2023",
		"volume":    "12",
		"number":    "3",
		"pages":     "1-10",
		"publisher": "Test Press",
		"doi":       "10.1000/xyz123",
		"url":       "https://doi.org/10.1000/xyz123",
	}, result.Entry.Fields)

	wantBibTeX := "@article{zhang2023large,\n" +
		"  author = {Zhang, San and Li, Si},\n" +
		"  title = {A Large Study of Things},\n" +
		"  journal = {Journal of Testing},\n" +
		"  year = {2023},\n" +
		"  volume = {12},\n" +
		"  number = {3},\n" +
		"  pages = {1-10},\n" +
		"  publisher = {Test Press},\n" +
		"  doi = {10.1000/xyz123},\n" +
		"  url = {https://doi.org/10.1000/xyz123}\n" +
		"}\n"
	assert.Equal(t, wantBibTeX, result.Entry.BibTeX)
}

func TestCrossrefEntryTypeMapping(t *testing.T) {
	server := newFixtureServer(t, func(w http.ResponseWriter, r *http.Request) {
		guess := strings.TrimPrefix(r.URL.Path, "/works/10.1000/")
		_, _ = fmt.Fprintf(w, `{"message":{"type":%q,"title":["A Study"],"author":[{"family":"Doe","given":"J"}],"issued":{"date-parts":[[2020]]}}}`, guess)
	})
	service := newTestService(t, server.URL)

	tests := []struct {
		crossrefType string
		want         string
	}{
		{"journal-article", "article"},
		{"proceedings-article", "inproceedings"},
		{"book", "book"},
		{"book-chapter", "incollection"},
		{"dissertation", "phdthesis"},
		{"report", "techreport"},
		{"posted-content", "misc"},
		{"other", "misc"},
	}
	for _, tc := range tests {
		t.Run(tc.crossrefType, func(t *testing.T) {
			result, err := service.Resolve(context.Background(), "user-1", "10.1000/"+tc.crossrefType)
			require.NoError(t, err)
			assert.Equal(t, tc.want, result.Entry.Type)
		})
	}
}

func TestCrossrefContainerTitlePlacement(t *testing.T) {
	server := newFixtureServer(t, bodyHandler("application/json", `{
	  "message": {
	    "type": "proceedings-article",
	    "title": ["A Paper"],
	    "container-title": ["Proceedings of Testing"],
	    "author": [{"family": "Doe", "given": "Jane"}],
	    "issued": {"date-parts": [[2021]]},
	    "DOI": "10.1000/proc"
	  }
	}`))
	service := newTestService(t, server.URL)

	result, err := service.Resolve(context.Background(), "user-1", "10.1000/proc")
	require.NoError(t, err)
	assert.Equal(t, "Proceedings of Testing", result.Entry.Fields["booktitle"])
	_, hasJournal := result.Entry.Fields["journal"]
	assert.False(t, hasJournal)
}

func TestCrossrefOrgAuthorAndWarnings(t *testing.T) {
	server := newFixtureServer(t, bodyHandler("application/json", `{
	  "message": {
	    "type": "posted-content",
	    "title": ["An Unsigned Dataset"],
	    "author": [{"name": "Open Data Collective"}, {}],
	    "DOI": "10.1000/ORG"
	  }
	}`))
	service := newTestService(t, server.URL)

	result, err := service.Resolve(context.Background(), "user-1", "10.1000/org")
	require.NoError(t, err)
	assert.Equal(t, "Open Data Collective", result.Entry.Fields["author"])
	assert.Equal(t, "10.1000/org", result.Entry.Fields["doi"])
	assert.Equal(t, []string{"missing year"}, result.Warnings)
	assert.Equal(t, "collectivendunsigned", result.Entry.Key)
}

func TestCrossrefEmptyTitleIsNotFound(t *testing.T) {
	server := newFixtureServer(t, bodyHandler("application/json", `{"message":{"type":"journal-article","title":["  "]}}`))
	service := newTestService(t, server.URL)

	_, err := service.Resolve(context.Background(), "user-1", "10.1000/empty")
	requireAPIError(t, err, 404, "Citation not found")
}
