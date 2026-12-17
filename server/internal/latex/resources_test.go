package latex

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"github.com/ulikunitz/xz"

	"github.com/0verL1nk/GraduateProject/server/internal/latex/profile"
	"github.com/0verL1nk/GraduateProject/server/internal/latex/texlive"
)

const testResourceProfile = "tl-test-profile"
const testResourceRepository = "https://ctan.example/systems/texlive/tlnet"

type resourceFixture struct {
	bundle   *profile.Bundle
	cache    *DiskCache
	engine   *gin.Engine
	server   *httptest.Server
	archive  []byte
	requests int
}

func sha512Hex(data []byte) string {
	digest := sha512.Sum512(data)
	return hex.EncodeToString(digest[:])
}

func tlpdbStanza(name string, size int, checksum string, files ...string) string {
	lines := []string{
		"name " + name, "revision 12345", "catalogue " + name,
		"catalogue-license LPPL-1.3c", fmt.Sprintf("containersize %d", size),
		"containerchecksum " + checksum, "runfiles",
	}
	for _, file := range files {
		lines = append(lines, " "+file)
	}
	return strings.Join(lines, "\n") + "\n\n"
}

func makeTestArchive(t *testing.T, content []byte) []byte {
	t.Helper()
	return makeTestArchiveFiles(t, map[string][]byte{"tex/latex/amsmath/amsmath.sty": content})
}

func makeTestArchiveFiles(t *testing.T, files map[string][]byte) []byte {
	t.Helper()
	var compressed bytes.Buffer
	xzWriter, err := xz.NewWriter(&compressed)
	require.NoError(t, err)
	tarWriter := tar.NewWriter(xzWriter)
	for name, content := range files {
		require.NoError(t, tarWriter.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(content))}))
		_, err = tarWriter.Write(content)
		require.NoError(t, err)
	}
	require.NoError(t, tarWriter.Close())
	require.NoError(t, xzWriter.Close())
	return compressed.Bytes()
}

func sha256Hex(data []byte) string {
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

func testTlpdbDocument(size int, checksum string) string {
	document := tlpdbStanza("amsmath", size, checksum, "tex/latex/amsmath/amsmath.sty")
	document += tlpdbStanza("duplicate", size, checksum, "tex/latex/duplicate/duplicate.sty")
	document += tlpdbStanza("amanother", size, checksum, "tex/latex/amanother/duplicate.sty")
	document += tlpdbStanza("texinifiles", size, checksum, "tex/xetex/config/xelatex.ini")
	document += tlpdbStanza("babel", size, checksum, "tex/generic/babel/hyphen.cfg")
	document += tlpdbStanza("cslatex", size, checksum, "tex/cslatex/base/hyphen.cfg")
	// TeX Live ships the same kernel file in both packages; kpathsea serves the
	// production copy and the profile must not report an ambiguous lookup.
	document += tlpdbStanza("latex", size, checksum, "tex/latex/base/glyphtounicode-cmex.tex")
	document += tlpdbStanza("latex-base-dev", size, checksum, "tex/latex-dev/base/glyphtounicode-cmex.tex")
	return document
}

func writeTestProfile(t *testing.T, archive []byte, lookups []profile.Lookup, derived map[string][]byte) *profile.Bundle {
	return writeTestProfilePinned(t, archive, len(archive), sha512Hex(archive), lookups, derived)
}

func writeTestProfilePinned(t *testing.T, archive []byte, size int, checksum string, lookups []profile.Lookup, derived map[string][]byte) *profile.Bundle {
	t.Helper()
	root := t.TempDir()
	if len(derived) > 0 {
		require.NoError(t, os.MkdirAll(filepath.Join(root, "derived"), 0o700))
		for name, data := range derived {
			require.NoError(t, os.WriteFile(filepath.Join(root, "derived", name), data, 0o600))
		}
	}
	var tlpdb bytes.Buffer
	writer, err := xz.NewWriter(&tlpdb)
	require.NoError(t, err)
	document := testTlpdbDocument(size, checksum)
	_, err = writer.Write([]byte(document))
	require.NoError(t, err)
	require.NoError(t, writer.Close())
	require.NoError(t, os.WriteFile(filepath.Join(root, "tlpdb.xz"), tlpdb.Bytes(), 0o600))

	var lookupsGzip bytes.Buffer
	gzipWriter := gzip.NewWriter(&lookupsGzip)
	encoded, err := json.Marshal(lookups)
	require.NoError(t, err)
	_, err = gzipWriter.Write(encoded)
	require.NoError(t, err)
	require.NoError(t, gzipWriter.Close())
	require.NoError(t, os.WriteFile(filepath.Join(root, "lookups.json.gz"), lookupsGzip.Bytes(), 0o600))

	digest := sha512.Sum512(tlpdb.Bytes())
	manifest := profile.Profile{
		SchemaVersion: 1,
		Profile:       testResourceProfile,
		Repository:    testResourceRepository,
		Tlpdb:         profile.TlpdbArtifact{Path: "tlpdb.xz", SHA512: hex.EncodeToString(digest[:]), Size: int64(tlpdb.Len())},
		Lookups:       profile.LookupsArtifact{SHA256: sha256Hex(lookupsGzip.Bytes()), Entries: len(lookups)},
		FormatSuffixes: []profile.FormatSuffix{
			{Kind: "xetex", Format: "26", Suffixes: []string{".tex", ".sty"}},
		},
	}
	raw, err := json.Marshal(manifest)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(root, "profile.json"), raw, 0o600))
	bundle, err := profile.Load(root)
	require.NoError(t, err)
	return bundle
}

func newTestResourceEngine(t *testing.T, bundle *profile.Bundle, archive []byte) *resourceFixture {
	t.Helper()
	gin.SetMode(gin.TestMode)
	fixture := &resourceFixture{archive: archive}
	fixture.server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fixture.requests++
		if !strings.HasPrefix(r.URL.Path, "/systems/texlive/tlnet/archive/") || !strings.HasSuffix(r.URL.Path, ".tar.xz") {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(archive)
	}))
	t.Cleanup(fixture.server.Close)
	target, err := url.Parse(fixture.server.URL)
	require.NoError(t, err)
	cache, err := NewDiskCache(t.TempDir(), 1<<20)
	require.NoError(t, err)
	service, err := newResourceService(bundle, cache, nil)
	require.NoError(t, err)
	service.archives.client.Transport = redirectingRoundTripper{base: fixture.server.Client().Transport, target: target}
	fixture.cache = cache
	fixture.bundle = bundle
	fixture.engine = gin.New()
	fixture.engine.GET("/texlive/profile", service.getProfile)
	fixture.engine.GET("/texlive/:profile/resolve/:kind/:format/*name", service.get)
	fixture.engine.HEAD("/texlive/:profile/resolve/:kind/:format/*name", service.get)
	fixture.engine.GET("/texlive/:profile/resolve/:kind", service.get)
	fixture.engine.HEAD("/texlive/:profile/resolve/:kind", service.get)
	fixture.engine.GET("/texlive/:profile/package-maps", service.getPackageMaps)
	fixture.engine.POST("/texlive/:profile/package-maps", service.getPackageMaps)
	return fixture
}

type redirectingRoundTripper struct {
	base   http.RoundTripper
	target *url.URL
}

func (r redirectingRoundTripper) RoundTrip(request *http.Request) (*http.Response, error) {
	cloned := request.Clone(request.Context())
	cloned.URL.Scheme = r.target.Scheme
	cloned.URL.Host = r.target.Host
	cloned.Host = r.target.Host
	response, err := r.base.RoundTrip(cloned)
	if response != nil {
		response.Request = request
	}
	return response, err
}

func (f *resourceFixture) get(t *testing.T, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	response := httptest.NewRecorder()
	f.engine.ServeHTTP(response, httptest.NewRequest(method, target, nil))
	return response
}

func TestResourceServiceServesIndexedFileFromCache(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	fixture := newTestResourceEngine(t, writeTestProfile(t, archive, nil, nil), archive)

	response := fixture.get(t, http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/amsmath.sty")
	require.Equal(t, http.StatusOK, response.Code)
	require.Equal(t, content, response.Body.Bytes())
	require.Equal(t, `"`+sha256Hex(content)+`"`, response.Header().Get("ETag"))
	require.Equal(t, sha256Hex(content), response.Header().Get("fileid"))
	require.Equal(t, "amsmath", response.Header().Get("X-PaperSage-Package"))
	require.Equal(t, testResourceProfile, response.Header().Get("X-PaperSage-Resource-Revision"))
	require.Equal(t, "*", response.Header().Get("Access-Control-Allow-Origin"))
	require.Contains(t, response.Header().Get("Cache-Control"), "immutable")
	require.Equal(t, "MISS", response.Header().Get("X-PaperSage-Cache"))
	require.Contains(t, response.Header().Get("Access-Control-Expose-Headers"), "X-PaperSage-Cache")

	again := fixture.get(t, http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/amsmath.sty")
	require.Equal(t, http.StatusOK, again.Code)
	require.Equal(t, "HIT", again.Header().Get("X-PaperSage-Cache"))
	require.Equal(t, 1, fixture.requests, "the second request must be served from the disk cache")
	require.Positive(t, fixture.cache.Bytes())
}

func TestResourceServiceServesLookupOverridesAndDerived(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	derived := []byte("% generated hyphen.cfg")

	bundle := writeTestProfile(t, archive, []profile.Lookup{
		{Kind: "xetex", Format: "26", Name: "hyphen.cfg", Source: "texmf-dist/tex/generic/babel/hyphen.cfg"},
		{Kind: "xetex", Format: "26", Name: "generated.cfg",
			Derived: &profile.Derived{SHA256: sha256Hex(derived), Size: int64(len(derived)), MediaType: "text/plain"}},
	}, map[string][]byte{sha256Hex(derived): derived})
	fixture := newTestResourceEngine(t, bundle, archive)

	override := fixture.get(t, http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/hyphen.cfg")
	require.Equal(t, http.StatusBadGateway, override.Code, "babel's hyphen.cfg is not in this fixture's archive")

	generated := fixture.get(t, http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/generated.cfg")
	require.Equal(t, http.StatusOK, generated.Code)
	require.Equal(t, derived, generated.Body.Bytes())
	require.Equal(t, sha256Hex(derived), generated.Header().Get("fileid"))
}

func TestResourceServiceRejectsUnknownAndAmbiguousNames(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	fixture := newTestResourceEngine(t, writeTestProfile(t, archive, nil, nil), archive)

	missing := fixture.get(t, http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/not-in-profile.sty")
	require.Equal(t, http.StatusNotFound, missing.Code)

	duplicate := fixture.get(t, http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/duplicate.sty")
	require.Equal(t, http.StatusConflict, duplicate.Code)
	require.Contains(t, duplicate.Body.String(), "amanother")

	wrongProfile := fixture.get(t, http.MethodGet, "/texlive/other/resolve/xetex/26/amsmath.sty")
	require.Equal(t, http.StatusNotFound, wrongProfile.Code)
}

func TestResourceServicePrefersProductionKernelOverLatexDev(t *testing.T) {
	content := []byte("% glyph unicode")
	archive := makeTestArchiveFiles(t, map[string][]byte{
		"tex/latex/base/glyphtounicode-cmex.tex":     content,
		"tex/latex-dev/base/glyphtounicode-cmex.tex": content,
	})
	fixture := newTestResourceEngine(t, writeTestProfile(t, archive, nil, nil), archive)

	response := fixture.get(t, http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/pdftex/11/glyphtounicode-cmex.tex")
	require.Equal(t, http.StatusOK, response.Code)
	require.Equal(t, string(content), response.Body.String())
}

func TestPreferProductionKernelOnlyDropsLatexDev(t *testing.T) {
	production := texlive.TexliveProvenance{Package: "latex", SourcePath: "tex/latex/base/a.tex"}
	development := texlive.TexliveProvenance{Package: "latex-base-dev", SourcePath: "tex/latex-dev/base/a.tex"}
	legacyDevelopment := texlive.TexliveProvenance{Package: "latex-dev", SourcePath: "tex/latex-dev/base/a.tex"}
	other := texlive.TexliveProvenance{Package: "other", SourcePath: "tex/latex/other/a.tex"}

	require.Equal(t, []texlive.TexliveProvenance{production}, preferProductionKernel([]texlive.TexliveProvenance{development, production}))
	require.Equal(t, []texlive.TexliveProvenance{production}, preferProductionKernel([]texlive.TexliveProvenance{legacyDevelopment, production}))
	require.Len(t, preferProductionKernel([]texlive.TexliveProvenance{development}), 1)
	require.Len(t, preferProductionKernel([]texlive.TexliveProvenance{production, other}), 2)
	require.Len(t, preferProductionKernel([]texlive.TexliveProvenance{development, other}), 2)
}

func TestResourceServiceHeadAnswersWithoutBody(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	fixture := newTestResourceEngine(t, writeTestProfile(t, archive, nil, nil), archive)
	response := fixture.get(t, http.MethodHead, "/texlive/"+testResourceProfile+"/resolve/xetex/26/amsmath.sty")
	require.Equal(t, http.StatusOK, response.Code)
	require.Equal(t, fmt.Sprint(len(content)), response.Header().Get("Content-Length"))
	require.Zero(t, response.Body.Len())
}

func TestResourceServiceReportsArchiveFailures(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	corrupted := append([]byte(nil), archive...)
	corrupted[len(corrupted)-1] ^= 0xff
	fixture := newTestResourceEngine(t, writeTestProfile(t, archive, nil, nil), corrupted)
	response := fixture.get(t, http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/amsmath.sty")
	require.Equal(t, http.StatusBadGateway, response.Code)
	require.Contains(t, response.Body.String(), "checksum")
}

func TestResourceServiceServesProfileDiscovery(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	fixture := newTestResourceEngine(t, writeTestProfile(t, archive, nil, nil), archive)
	response := fixture.get(t, http.MethodGet, "/texlive/profile")
	require.Equal(t, http.StatusOK, response.Code)
	require.JSONEq(t, `{"profile":"`+testResourceProfile+`"}`, response.Body.String())
	require.Equal(t, "no-store", response.Header().Get("Cache-Control"))
}

func TestResourceServiceFallsBackWhenTheSnapshotIsBotGated(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	bundle := writeTestProfile(t, archive, nil, nil)
	bundle.Profile.Repository = "https://snapshot.example/tlnet"
	bundle.Profile.Mirror = testResourceRepository

	requests := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if requests == 1 {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte("<html>challenge</html>"))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(archive)
	}))
	t.Cleanup(server.Close)
	target, err := url.Parse(server.URL)
	require.NoError(t, err)
	cache, err := NewDiskCache(t.TempDir(), 1<<20)
	require.NoError(t, err)
	service, err := newResourceService(bundle, cache, nil)
	require.NoError(t, err)
	service.archives.client.Transport = redirectingRoundTripper{base: server.Client().Transport, target: target}
	engine := gin.New()
	engine.GET("/texlive/:profile/resolve/:kind/:format/*name", service.get)

	response := httptest.NewRecorder()
	engine.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/amsmath.sty", nil))
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, content, response.Body.Bytes())
	require.Equal(t, 2, requests, "the bot-gated primary must be followed by the mirror")
}

func TestResourceServiceReportsAnHTMLChallengeClearly(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	bundle := writeTestProfile(t, archive, nil, nil)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte("<html>challenge</html>"))
	}))
	t.Cleanup(server.Close)
	target, err := url.Parse(server.URL)
	require.NoError(t, err)
	cache, err := NewDiskCache(t.TempDir(), 1<<20)
	require.NoError(t, err)
	service, err := newResourceService(bundle, cache, nil)
	require.NoError(t, err)
	service.archives.client.Transport = redirectingRoundTripper{base: server.Client().Transport, target: target}
	engine := gin.New()
	engine.GET("/texlive/:profile/resolve/:kind/:format/*name", service.get)

	response := httptest.NewRecorder()
	engine.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/amsmath.sty", nil))
	require.Equal(t, http.StatusBadGateway, response.Code)
	require.Contains(t, response.Body.String(), "HTML page")
}

func TestResourceServiceServesExactNamesOutsideTheFormatSuffixList(t *testing.T) {
	amsmath := []byte("% amsmath resource")
	ini := []byte("% xelatex ini")
	archive := makeTestArchiveFiles(t, map[string][]byte{
		"tex/latex/amsmath/amsmath.sty": amsmath,
		"tex/xetex/config/xelatex.ini":  ini,
	})
	fixture := newTestResourceEngine(t, writeTestProfile(t, archive, nil, nil), archive)
	response := fixture.get(t, http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex?format=26&name=xelatex.ini")
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, ini, response.Body.Bytes())
}

func TestResourceServiceRefreshesTheIndexWhenUpstreamDrifted(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	// The embedded profile pins stale metadata for every package.
	stale := strings.Repeat("b", 128)
	bundle := writeTestProfilePinned(t, archive, len(archive)+1, stale, nil, nil)

	var compressed bytes.Buffer
	writer, err := xz.NewWriter(&compressed)
	require.NoError(t, err)
	_, err = writer.Write([]byte(testTlpdbDocument(len(archive), sha512Hex(archive))))
	require.NoError(t, err)
	require.NoError(t, writer.Close())
	freshTlpdb := compressed.Bytes()

	requests := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if strings.HasSuffix(r.URL.Path, "/tlpkg/texlive.tlpdb.xz") {
			_, _ = w.Write(freshTlpdb)
			return
		}
		_, _ = w.Write(archive)
	}))
	t.Cleanup(server.Close)
	target, err := url.Parse(server.URL)
	require.NoError(t, err)
	cache, err := NewDiskCache(t.TempDir(), 1<<20)
	require.NoError(t, err)
	service, err := newResourceService(bundle, cache, nil)
	require.NoError(t, err)
	service.archives.client.Transport = redirectingRoundTripper{base: server.Client().Transport, target: target}
	engine := gin.New()
	engine.GET("/texlive/:profile/resolve/:kind/:format/*name", service.get)

	response := httptest.NewRecorder()
	engine.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/amsmath.sty", nil))
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, content, response.Body.Bytes())
	_, statErr := os.Stat(cache.TlpdbPath())
	require.NoError(t, statErr, "the refreshed tlpdb must be persisted")
}

type primaryErrorRoundTripper struct {
	base        http.RoundTripper
	target      *url.URL
	failHost    string
	failErr     error
	primaryHits int
	mirrorHits  int
}

func (r *primaryErrorRoundTripper) RoundTrip(request *http.Request) (*http.Response, error) {
	if request.URL.Hostname() == r.failHost {
		r.primaryHits++
		return nil, r.failErr
	}
	r.mirrorHits++
	cloned := request.Clone(request.Context())
	cloned.URL.Scheme = r.target.Scheme
	cloned.URL.Host = r.target.Host
	cloned.Host = r.target.Host
	response, err := r.base.RoundTrip(cloned)
	if response != nil {
		response.Request = request
	}
	return response, err
}

func TestResourceRepositoriesIncludeDefaultsDeduplicateAndAllowOverride(t *testing.T) {
	bundle := &profile.Bundle{Profile: profile.Profile{
		Repository: testResourceRepository,
		Mirror:     testResourceRepository,
	}}
	repositories, err := resourceRepositories(bundle, nil)
	require.NoError(t, err)
	require.Equal(t, append([]string{testResourceRepository}, defaultResourceMirrors...), repositories)

	overridden, err := resourceRepositories(bundle, []string{
		" https://mirror-a.example/tlnet/ ",
		"https://mirror-b.example/tlnet",
		"https://mirror-a.example/tlnet",
	})
	require.NoError(t, err)
	require.Equal(t, []string{
		testResourceRepository,
		"https://mirror-a.example/tlnet",
		"https://mirror-b.example/tlnet",
	}, overridden)

	_, err = resourceRepositories(bundle, []string{"http://insecure.example/tlnet"})
	require.ErrorContains(t, err, "external HTTPS")
}

func TestResourceServiceFallsBackToNextRepositoryOnServerError(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	bundle := writeTestProfile(t, archive, nil, nil)
	bundle.Profile.Repository = "https://ctan.example/primary/systems/texlive/tlnet"
	primaryHits, mirrorHits := 0, 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/primary/"):
			primaryHits++
			http.Error(w, "upstream bad gateway", http.StatusBadGateway)
		case strings.HasPrefix(r.URL.Path, "/backup/systems/texlive/tlnet/archive/"):
			mirrorHits++
			_, _ = w.Write(archive)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	target, err := url.Parse(server.URL)
	require.NoError(t, err)
	cache, err := NewDiskCache(t.TempDir(), 1<<20)
	require.NoError(t, err)
	service, err := newResourceService(bundle, cache, []string{"https://ctan.example/backup/systems/texlive/tlnet"})
	require.NoError(t, err)
	service.archives.client.Transport = redirectingRoundTripper{base: server.Client().Transport, target: target}
	engine := gin.New()
	engine.GET("/texlive/:profile/resolve/:kind/:format/*name", service.get)

	response := httptest.NewRecorder()
	engine.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/amsmath.sty", nil))
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, content, response.Body.Bytes())
	require.Equal(t, 1, primaryHits)
	require.Equal(t, 1, mirrorHits)
}

func TestResourceServiceFallsBackToNextRepositoryOnTransportError(t *testing.T) {
	content := []byte("% amsmath resource")
	archive := makeTestArchive(t, content)
	cases := []struct {
		name    string
		failErr error
	}{
		{name: "tls handshake failure", failErr: errors.New("tls: handshake failure")},
		{name: "request timeout", failErr: context.DeadlineExceeded},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bundle := writeTestProfile(t, archive, nil, nil)
			bundle.Profile.Repository = "https://primary.example/systems/texlive/tlnet"
			serverHits := 0
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if !strings.HasPrefix(r.URL.Path, "/systems/texlive/tlnet/archive/") {
					http.NotFound(w, r)
					return
				}
				serverHits++
				_, _ = w.Write(archive)
			}))
			t.Cleanup(server.Close)
			target, err := url.Parse(server.URL)
			require.NoError(t, err)
			cache, err := NewDiskCache(t.TempDir(), 1<<20)
			require.NoError(t, err)
			service, err := newResourceService(bundle, cache, []string{"https://backup.example/systems/texlive/tlnet"})
			require.NoError(t, err)
			transport := &primaryErrorRoundTripper{
				base: server.Client().Transport, target: target,
				failHost: "primary.example", failErr: tc.failErr,
			}
			service.archives.client.Transport = transport
			engine := gin.New()
			engine.GET("/texlive/:profile/resolve/:kind/:format/*name", service.get)

			response := httptest.NewRecorder()
			engine.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/texlive/"+testResourceProfile+"/resolve/xetex/26/amsmath.sty", nil))
			require.Equal(t, http.StatusOK, response.Code, response.Body.String())
			require.Equal(t, content, response.Body.Bytes())
			require.Equal(t, 1, transport.primaryHits)
			require.Equal(t, 1, transport.mirrorHits)
			require.Equal(t, 1, serverHits)
		})
	}
}
