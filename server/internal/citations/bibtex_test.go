package citations

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestFormatEntryIsDeterministicAndCanonical(t *testing.T) {
	entry := BibEntry{Type: "article", Key: "key1"}
	entry.SetField("year", "2023")
	entry.SetField("title", "Title")
	entry.SetField("author", "Zhang, San")
	entry.SetField("journal", "Journal")
	entry.SetField("url", "https://example.org/a_b")

	first := FormatEntry(entry)
	assert.Equal(t, first, FormatEntry(entry))
	assert.Equal(t,
		"@article{key1,\n  author = {Zhang, San},\n  title = {Title},\n  journal = {Journal},\n  year = {2023},\n  url = {https://example.org/a_b}\n}\n",
		first)
}

func TestFormatEntryUsesCanonicalArxivFieldNames(t *testing.T) {
	entry := BibEntry{Type: "misc", Key: "arxiv1"}
	entry.SetField("eprint", "2301.12345")
	entry.SetField("archiveprefix", "arXiv")
	entry.SetField("primaryclass", "quant-ph")
	got := FormatEntry(entry)
	assert.Contains(t, got, "  eprint = {2301.12345}")
	assert.Contains(t, got, "  archivePrefix = {arXiv}")
	assert.Contains(t, got, "  primaryClass = {quant-ph}")
}

func TestFieldsMapExposesCanonicalNames(t *testing.T) {
	entry := BibEntry{Type: "misc", Key: "k"}
	entry.SetField("archiveprefix", "arXiv")
	entry.SetField("title", "T")
	assert.Equal(t, map[string]string{"archivePrefix": "arXiv", "title": "T"}, entry.FieldsMap())
}

func TestEscapeBibValueEscapesStructuralCharacters(t *testing.T) {
	assert.Equal(t, `A \& B \{x\} 50\%`, EscapeBibValue("A & B {x} 50%"))
	assert.Equal(t, `a\_b`, EscapeBibValue("a_b"))
}

func TestStripMarkupRemovesTagsAndEntities(t *testing.T) {
	assert.Equal(t, "A & B Study", StripMarkup("<jats:p>A &amp; B</jats:p> <i>Study</i>"))
}

func TestGenerateCiteKeyUsesAuthorYearAndTitleWord(t *testing.T) {
	assert.Equal(t, "zhang2023large", GenerateCiteKey("Zhang", "2023", "A Large Study of Things"))
	assert.Equal(t, "muller2021deep", GenerateCiteKey("Müller", "2021", "Deep Learning"))
	assert.Equal(t, "ref2024", GenerateCiteKey("张", "2024", "大模型辅助写作"))
	assert.Equal(t, "ref", GenerateCiteKey("", "", "——"))
}

func TestValidCiteKey(t *testing.T) {
	assert.True(t, ValidCiteKey("zhang2023large"))
	assert.True(t, ValidCiteKey("ref:2024/a+b-c.d_e"))
	assert.False(t, ValidCiteKey(""))
	assert.False(t, ValidCiteKey("-starts-with-dash"))
	assert.False(t, ValidCiteKey("has space"))
	require.False(t, ValidCiteKey(string(make([]byte, 70))))
}
