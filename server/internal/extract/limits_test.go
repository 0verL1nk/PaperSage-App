package extract

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/0verL1nk/GraduateProject/server/internal/testpdf"
)

// makePDF builds a valid, parseable PDF whose page streams are supplied by the test.
func makePDF(streams ...string) []byte { return testpdf.MakePDF(streams...) }

type cancelAtCheck struct {
	context.Context
	checks int
	at     int
}

func (c *cancelAtCheck) Err() error {
	c.checks++
	if c.checks >= c.at {
		return context.Canceled
	}
	return nil
}

func makeDOCX(t *testing.T, body string) ([]byte, string) {
	t.Helper()
	doc := `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` + body + `</w:body></w:document>`
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("word/document.xml")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte(doc)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes(), doc
}

func TestDOCXDecompressionLimit(t *testing.T) {
	data, doc := makeDOCX(t, `<w:p><w:r><w:t>`+strings.Repeat("a", 4000)+`</w:t></w:r></w:p>`)
	if len(data) >= len(doc) {
		t.Fatal("fixture must actually compress")
	}
	got, err := docxWithLimits(context.Background(), data, len(doc)-1, len(doc))
	if !errors.Is(err, ErrLimitExceeded) || got != "" {
		t.Fatalf("overflow = %q, %v", got, err)
	}
	got, err = docxWithLimits(context.Background(), data, len(doc), len(doc))
	if err != nil || got != strings.Repeat("a", 4000) {
		t.Fatalf("exact limit = %q, %v", got, err)
	}
}

func TestDOCXOutputLimitAcrossParagraphs(t *testing.T) {
	data, doc := makeDOCX(t, `<w:p><w:r><w:t>abc</w:t></w:r></w:p><w:p><w:r><w:t>def</w:t></w:r></w:p>`)
	got, err := docxWithLimits(context.Background(), data, len(doc), 6)
	if !errors.Is(err, ErrLimitExceeded) || got != "" {
		t.Fatalf("overflow = %q, %v", got, err)
	}
	got, err = docxWithLimits(context.Background(), data, len(doc), 7)
	if err != nil || got != "abc\ndef" {
		t.Fatalf("exact limit = %q, %v", got, err)
	}
}

func TestDOCXRunsWhitespaceAndBoundaries(t *testing.T) {
	data, _ := makeDOCX(t, `<w:p><w:r><w:t>anti</w:t></w:r><w:r><w:t>body</w:t></w:r><w:r><w:t xml:space="preserve"> binds </w:t><w:tab/><w:t>cell</w:t><w:br/><w:t>line</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve"> next </w:t></w:r></w:p>`)
	got, err := Text(context.Background(), data, "paper.docx", "", 0)
	if err != nil || got != "antibody binds \tcell\nline\n next " {
		t.Fatalf("text = %q, %v", got, err)
	}
}

func TestDOCXIgnoresTabDefinitionsButKeepsRunTabs(t *testing.T) {
	data, _ := makeDOCX(t, `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>hello</w:t><w:tab/><w:t>world</w:t><w:br/><w:t xml:space="preserve"> next </w:t></w:r></w:p>`)
	got, err := Text(context.Background(), data, "paper.docx", "", 0)
	if err != nil || got != "hello\tworld\n next " {
		t.Fatalf("text = %q, %v", got, err)
	}
}

func TestDOCXInheritedXMLSpace(t *testing.T) {
	data, _ := makeDOCX(t, `<w:p xml:space="preserve"><w:hyperlink><w:r><w:t> before </w:t><w:t xml:space="default"> after </w:t></w:r></w:hyperlink></w:p>`)
	got, err := Text(context.Background(), data, "paper.docx", "", 0)
	if err != nil || got != " before after" {
		t.Fatalf("text = %q, %v", got, err)
	}
}

func TestDOCXCancelDuringExtraction(t *testing.T) {
	data, doc := makeDOCX(t, `<w:p><w:r><w:t>`+strings.Repeat("a", 4000)+`</w:t></w:r></w:p>`)
	ctx := &cancelAtCheck{Context: context.Background(), at: 6}
	got, err := docxWithLimits(ctx, data, len(doc), len(doc))
	if !errors.Is(err, context.Canceled) || got != "" {
		t.Fatalf("canceled = %q, %v", got, err)
	}
}

func TestPDFCorruptPageOffsetReturnsError(t *testing.T) {
	data := makePDF("BT /F1 12 Tf (first page) Tj ET", "BT /F1 12 Tf (second page) Tj ET")
	xref := bytes.Index(data, []byte("xref\n"))
	if xref < 0 {
		t.Fatal("missing xref")
	}
	entries := xref + len("xref\n0 8\n")
	copy(data[entries+4*20:entries+4*20+10], "0000000001")
	defer func() {
		if recovered := recover(); recovered != nil {
			t.Errorf("malformed PDF panicked: %v", recovered)
		}
	}()
	text, err := PDF(data)
	if err == nil || text != "" {
		t.Fatalf("expected error and empty text, got %q, %v", text, err)
	}
}

func TestPDFCancelBetweenPages(t *testing.T) {
	data := makePDF("BT /F1 12 Tf (first page) Tj ET", "BT /F1 12 Tf Tj ET")
	ctx := &cancelAtCheck{Context: context.Background(), at: 5}
	text, err := Text(ctx, data, "test.pdf", "application/pdf", 0)
	if !errors.Is(err, context.Canceled) || text != "" {
		t.Fatalf("expected cancellation before malformed second page, got %q, %v", text, err)
	}
}

func TestPDFPagesHaveSeparator(t *testing.T) {
	data := makePDF("BT /F1 12 Tf (first page) Tj ET", "BT /F1 12 Tf (second page) Tj ET")
	text, err := Text(context.Background(), data, "test.pdf", "application/pdf", 0)
	if err != nil || !strings.Contains(text, "first page\n\nsecond page") {
		t.Fatalf("page boundary missing: %q, %v", text, err)
	}
}

func TestPDFPageOutputLimit(t *testing.T) {
	data := makePDF("BT /F1 12 Tf (first page) Tj ET", "BT /F1 12 Tf (second page) Tj ET")
	full, err := pdfWithLimit(context.Background(), data, 1024)
	if err != nil || !strings.Contains(full, "second page") {
		t.Fatalf("full extraction = %q, %v", full, err)
	}
	exact, err := pdfWithLimit(context.Background(), data, len(full))
	if err != nil || exact != full {
		t.Fatalf("exact limit = %q, %v", exact, err)
	}
	got, err := pdfWithLimit(context.Background(), data, len(full)-1)
	if !errors.Is(err, ErrLimitExceeded) || got != "" {
		t.Fatalf("overflow = %q, %v", got, err)
	}
	badLaterPage := makePDF("BT /F1 12 Tf (first page) Tj ET", "BT /F1 12 Tf Tj ET")
	got, err = pdfWithLimit(context.Background(), badLaterPage, 2)
	if !errors.Is(err, ErrLimitExceeded) || got != "" {
		t.Fatalf("should stop before second page = %q, %v", got, err)
	}
}

type cancelReader struct {
	cancel context.CancelFunc
}

func (r cancelReader) Read(p []byte) (int, error) {
	r.cancel()
	p[0] = 'x'
	return 1, nil
}

func TestContextReaderStopsAfterCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := &contextReader{ctx: ctx, reader: cancelReader{cancel: cancel}}
	buf := make([]byte, 1)
	if n, err := r.Read(buf); n != 1 || err != nil {
		t.Fatalf("first read = %d, %v", n, err)
	}
	if n, err := r.Read(buf); n != 0 || !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled read = %d, %v", n, err)
	}
}
