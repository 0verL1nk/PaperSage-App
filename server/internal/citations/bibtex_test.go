package citations

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestEscapeBibTeX(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{in: "Plain title", want: "Plain title"},
		{in: "Cost & Benefit", want: `Cost \& Benefit`},
		{in: "100% _real_ #1", want: `100\% \_real\_ \#1`},
		{in: "$5 {tag} ^ ~", want: `\$5 \{tag\} \^ \~`},
		{in: `C:\path`, want: `C:\\path`},
	}
	for _, tc := range tests {
		assert.Equal(t, tc.want, escapeBibTeX(tc.in), tc.in)
	}
}

func TestRenderBibTeXFieldOrder(t *testing.T) {
	// renderBibTeX 接收已转义字段（buildEntry 负责转义），这里只验证顺序与格式。
	fields := map[string]string{
		"zeta":   "z",
		"title":  `T \& T`,
		"author": "A, B",
		"year":   "2020",
		"alpha":  "a",
	}
	got := renderBibTeX("book", "a2020t", fields)
	want := "@book{a2020t,\n" +
		"  author = {A, B},\n" +
		"  title = {T \\& T},\n" +
		"  year = {2020},\n" +
		"  alpha = {a},\n" +
		"  zeta = {z}\n" +
		"}\n"
	assert.Equal(t, want, got)
}

func TestBuildEntryEscapesTextFieldsOnly(t *testing.T) {
	entry := buildEntry("article", map[string]string{
		"author": "Doe, Jane & Co",
		"title":  "Cost & Benefit: 100% _x_",
		"doi":    "10.1000/xyz_1",
		"url":    "https://example.com/a_b",
	})
	assert.Equal(t, `Doe, Jane \& Co`, entry.Fields["author"])
	assert.Equal(t, `Cost \& Benefit: 100\% \_x\_`, entry.Fields["title"])
	assert.Equal(t, "10.1000/xyz_1", entry.Fields["doi"])
	assert.Equal(t, "https://example.com/a_b", entry.Fields["url"])
	assert.Contains(t, entry.BibTeX, `  title = {Cost \& Benefit: 100\% \_x\_}`)
}

func TestCiteKey(t *testing.T) {
	tests := []struct {
		name   string
		fields map[string]string
		want   string
	}{
		{
			name:   "family year title word",
			fields: map[string]string{"author": "Zhang, San and Li, Si", "year": "2023", "title": "A Large Study of Things"},
			want:   "zhang2023large",
		},
		{
			name:   "no author falls back to ref",
			fields: map[string]string{"title": "An Empirical Study", "year": "2022"},
			want:   "ref2022empirical",
		},
		{
			name:   "missing year",
			fields: map[string]string{"author": "Doe, Jane", "title": "Testing BibTeX Keys"},
			want:   "doendtesting",
		},
		{
			name:   "non-ascii stripped and short stopwords skipped",
			fields: map[string]string{"author": "Müller, Hans", "title": "Über & Beyond", "year": "2020"},
			want:   "mller2020beyond",
		},
		{
			name:   "nothing usable",
			fields: map[string]string{"author": "!!!", "title": "of the a", "year": ""},
			want:   "refnd",
		},
		{
			name:   "short first title words skipped",
			fields: map[string]string{"author": "Li, Si", "title": "On Big Data", "year": "2023"},
			want:   "li2023data",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, citeKey(tc.fields))
		})
	}
}
