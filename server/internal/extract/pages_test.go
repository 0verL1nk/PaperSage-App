package extract

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// PDF 按物理页切分：Page 从 1 起，Start/End 区间恰好覆盖该页文本。
func TestTextPagesPhysicalPages(t *testing.T) {
	data := makePDF(
		"BT /F1 12 Tf (first page) Tj ET",
		"BT /F1 12 Tf (second page) Tj ET",
	)
	text, spans, err := TextPages(context.Background(), data, "sample.pdf", "application/pdf", 0)
	require.NoError(t, err)
	require.Len(t, spans, 2)
	assert.Equal(t, 1, spans[0].Page)
	assert.Equal(t, 2, spans[1].Page)
	assert.Contains(t, text[spans[0].Start:spans[0].End], "first page")
	assert.Contains(t, text[spans[1].Start:spans[1].End], "second page")

	// 非 PDF 走 Text，不产生页码区间。
	plain, spans, err := TextPages(context.Background(), []byte("plain text"), "notes.txt", "text/plain", 0)
	require.NoError(t, err)
	assert.Equal(t, "plain text", plain)
	assert.Empty(t, spans)
}
