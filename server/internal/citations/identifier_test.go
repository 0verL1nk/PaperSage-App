package citations

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestParseIdentifier(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		kind    string
		value   string
		invalid bool
	}{
		{name: "doi", raw: "10.1000/xyz123", kind: "doi", value: "10.1000/xyz123"},
		{name: "doi url", raw: "https://doi.org/10.1000/xyz123", kind: "doi", value: "10.1000/xyz123"},
		{name: "doi dx url", raw: "http://dx.doi.org/10.1000/xyz123", kind: "doi", value: "10.1000/xyz123"},
		{name: "doi prefix", raw: "doi:10.1000/xyz123", kind: "doi", value: "10.1000/xyz123"},
		{name: "doi with punctuation", raw: "10.1038/s41586-020-2649-2", kind: "doi", value: "10.1038/s41586-020-2649-2"},
		{name: "doi trailing pdf", raw: "10.1000/xyz123.pdf", kind: "doi", value: "10.1000/xyz123"},
		{name: "arxiv new", raw: "2301.12345", kind: "arxiv", value: "2301.12345"},
		{name: "arxiv new version", raw: "2301.12345v2", kind: "arxiv", value: "2301.12345"},
		{name: "arxiv prefix", raw: "arXiv:2301.12345v1", kind: "arxiv", value: "2301.12345"},
		{name: "arxiv abs prefix", raw: "abs/2301.12345", kind: "arxiv", value: "2301.12345"},
		{name: "arxiv trailing pdf", raw: "2301.12345v1.pdf", kind: "arxiv", value: "2301.12345"},
		{name: "arxiv old", raw: "hep-th/9901001", kind: "arxiv", value: "hep-th/9901001"},
		{name: "arxiv old version", raw: "hep-th/9901001v3", kind: "arxiv", value: "hep-th/9901001"},
		{name: "arxiv old pdf", raw: "hep-th/9901001v2.pdf", kind: "arxiv", value: "hep-th/9901001"},
		{name: "arxiv with subject class", raw: "math.GT/0309136", kind: "arxiv", value: "math.GT/0309136"},
		{name: "empty", raw: "   ", invalid: true},
		{name: "plain text", raw: "not-an-id", invalid: true},
		{name: "wrong doi prefix", raw: "11.1000/xyz123", invalid: true},
		{name: "doi without suffix", raw: "10.1000", invalid: true},
		{name: "arxiv too short", raw: "2301.123", invalid: true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			id, err := ParseIdentifier(tc.raw)
			if tc.invalid {
				require.Error(t, err)
				requireAPIError(t, err, 400, "Invalid citation identifier")
				return
			}
			require.NoError(t, err)
			assert.Equal(t, tc.kind, id.Kind)
			assert.Equal(t, tc.value, id.Value)
		})
	}
}

func TestIdentifierCacheKey(t *testing.T) {
	doi, err := ParseIdentifier("10.1000/XYZ123")
	require.NoError(t, err)
	assert.Equal(t, "doi:10.1000/xyz123", doi.CacheKey())

	arxiv, err := ParseIdentifier("2301.12345v4")
	require.NoError(t, err)
	assert.Equal(t, "arxiv:2301.12345", arxiv.CacheKey())
}
