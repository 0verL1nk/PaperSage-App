package ragfake

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// 确认测试替身与生产 HashEmbedder 行为一致：Describe 报告 hash，维度按需。
func TestNewReusesHashEmbedder(t *testing.T) {
	e := New(8)
	model, dim := e.Describe()
	require.Equal(t, "hash", model)
	require.Equal(t, 8, dim)

	vecs, err := e.Embed(context.Background(), []string{"对比学习", "contrastive learning"})
	require.NoError(t, err)
	require.Len(t, vecs, 2)
	require.Len(t, vecs[0], 8)
	require.Len(t, vecs[1], 8)
}
