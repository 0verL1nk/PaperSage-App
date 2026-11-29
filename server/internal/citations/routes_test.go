package citations

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fakeResolver struct {
	meta *Metadata
	err  error
}

func (f fakeResolver) Resolve(context.Context, Identifier) (*Metadata, error) {
	return f.meta, f.err
}

func testMetadata() *Metadata {
	return &Metadata{
		Source: "crossref", DOI: "10.1000/xyz", EntryType: "article",
		Title: "A Large Study", Authors: []string{"Zhang, San"}, Year: "2023",
		Venue: "Journal of Things", Volume: "12", Pages: "100-110",
	}
}

func TestServiceResolveGeneratesEntryAndKey(t *testing.T) {
	service := NewService(fakeResolver{meta: testMetadata()}, 20)
	result, err := service.Resolve(context.Background(), uuid.New(), "10.1000/xyz")
	require.NoError(t, err)
	assert.Equal(t, "doi", result.Kind)
	assert.Equal(t, "10.1000/xyz", result.Value)
	assert.Equal(t, "article", result.Entry.Type)
	assert.Equal(t, "zhang2023large", result.Entry.Key)
	assert.Equal(t, "Zhang, San", result.Entry.Fields["author"])
	assert.Contains(t, result.Entry.Bibtex, "@article{zhang2023large,")
	assert.Empty(t, result.Warnings)
}

func TestServiceResolveRejectsInvalidIdentifierWithoutCallingUpstream(t *testing.T) {
	service := NewService(fakeResolver{err: errors.New("should not be called")}, 20)
	_, err := service.Resolve(context.Background(), uuid.New(), "https://example.com/evil")
	assert.ErrorIs(t, err, ErrInvalidIdentifier)
}

func TestServiceResolveRateLimitsPerUser(t *testing.T) {
	service := NewService(fakeResolver{meta: testMetadata()}, 1)
	user := uuid.New()
	_, err := service.Resolve(context.Background(), user, "10.1000/xyz")
	require.NoError(t, err)
	_, err = service.Resolve(context.Background(), user, "10.1000/xyz")
	var requestErr *RequestError
	require.True(t, errors.As(err, &requestErr))
	assert.Equal(t, 429, requestErr.Code)

	// 另一个用户不受影响。
	_, err = service.Resolve(context.Background(), uuid.New(), "10.1000/xyz")
	require.NoError(t, err)
}

func TestServiceResolvePropagatesUpstreamErrors(t *testing.T) {
	service := NewService(fakeResolver{err: ErrMetadataNotFound}, 20)
	_, err := service.Resolve(context.Background(), uuid.New(), "10.1000/missing")
	assert.ErrorIs(t, err, ErrMetadataNotFound)
}
