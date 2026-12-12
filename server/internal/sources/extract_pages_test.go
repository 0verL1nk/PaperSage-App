package sources

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
	"github.com/0verL1nk/GraduateProject/server/internal/testpdf"
)

// PDF 抽取必须把物理页码落库到 source_segments，并标记 text-v2。
func TestExtractVersionPDFPhysicalPages(t *testing.T) {
	svc, db, _, _, pid, vid := setupService(t)
	ctx := context.Background()

	var ver store.SourceVersion
	require.NoError(t, db.First(&ver, "id = ?", vid).Error)
	require.NoError(t, db.Model(&store.Document{}).Where("source_id = ?", ver.SourceID).
		Updates(map[string]any{"name": "paper.pdf", "type": "application/pdf"}).Error)
	pdf := testpdf.MakePDF(
		"BT /F1 12 Tf (page one) Tj ET",
		"BT /F1 12 Tf (page two) Tj ET",
	)
	require.NoError(t, svc.Storage.Put(ctx, ver.S3Key, pdf))
	require.NoError(t, svc.ExtractVersion(ctx, pid, vid))

	var ext store.SourceExtraction
	require.NoError(t, db.Where("source_version_id = ? AND extractor_version = ?", vid, ExtractorVersion).
		First(&ext).Error)
	assert.Equal(t, "ready", ext.State)
	assert.Equal(t, "text-v2", ext.ExtractorVersion)
	require.NotNil(t, ext.TextS3Key)

	text, err := svc.Storage.Get(ctx, *ext.TextS3Key)
	require.NoError(t, err)
	assert.EqualValues(t, len(text), ext.TextBytes)

	var segs []store.SourceSegment
	require.NoError(t, db.Where("extraction_id = ?", ext.ID).Order("ordinal").Find(&segs).Error)
	require.Len(t, segs, 2)
	wantPages := []int{1, 2}
	wantTexts := []string{"page one", "page two"}
	for i := range segs {
		assert.Equal(t, i, segs[i].Ordinal)
		assert.Equal(t, "page", segs[i].LocatorKind)
		require.NotNil(t, segs[i].PhysicalPage, "第 %d 段必须有物理页码", i)
		assert.Equal(t, wantPages[i], *segs[i].PhysicalPage)
		assert.Contains(t, string(text[segs[i].StartByte:segs[i].EndByte]), wantTexts[i])
	}
}
