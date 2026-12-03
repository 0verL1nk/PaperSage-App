# SyncTeX test fixtures

Real `.synctex` output produced by a real PDFTeX, not hand-authored records.
They exist so the parser is tested against the format an engine actually emits.

## Provenance

Generated with the host `pdflatex` (TeX Live 2026, `-synctex=1`; `single` uses
`-synctex=-1` for the uncompressed form). Sources are committed next to each
fixture so the output can be regenerated and diffed:

| Fixture | Source | Compiler flag |
|---|---|---|
| `single.synctex` | `single.main.tex` | `-synctex=-1` (plain) |
| `multi.synctex.gz` | `multi.main.tex` + `multi.绪论.tex` | `-synctex=1` (gzip) |

`multi` includes the chapter via `\input{章节/绪论.tex}` so the multi-file and
Chinese-directory paths are covered by real output.

## The one transformation applied

A host build records absolute paths such as
`/tmp/synctex-fix/multi/./main.tex`. The in-browser WASM engine works in
`/work`, so the fixture rewrites only that prefix:

```
sed 's|/tmp/synctex-fix/multi/|/work/|g'
```

Nothing else is changed — every `Input:` tag, page record, node record and
coordinate is byte-for-byte what the engine wrote. Paths into the TeX
distribution (`/usr/share/texlive/...`) are kept verbatim: they are the case
that must never become a navigation target.

## Regenerating

```bash
mkdir -p /tmp/synctex-fix/{single,multi/章节}
# write the .tex sources as committed here, then:
cd /tmp/synctex-fix/single && pdflatex -synctex=-1 -interaction=nonstopmode main.tex
cd /tmp/synctex-fix/multi  && pdflatex -synctex=1  -interaction=nonstopmode main.tex
```

Rewrite the prefix as above and replace the fixtures.
