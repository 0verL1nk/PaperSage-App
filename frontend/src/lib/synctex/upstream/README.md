# Vendored SyncTeX parser

Source: [`corca-ai/wasmtex`](https://github.com/corca-ai/wasmtex) at commit
`48b059a19197c88ebc64effa3bfc30db60c5ede3`, files `src/synctex/synctex-parser.ts`
and `src/synctex/synctex-query-result.ts`.

Licence: MIT (SyncTeX reference implementation © 2008–2017 Jérôme Laurens).
Full text in [`LICENSE-SyncTeX.txt`](./LICENSE-SyncTeX.txt), including the
non-endorsement clause.

## Why vendor instead of depend

The npm package named `wasmtex` is a **different project** (`bofeizhu/wasmtex`)
and exposes no `./synctex` entry point. The parser is copied from source so the
exact revision is pinned and reviewable.

## Changes from upstream

Two lines only, both in `synctex-parser.ts`, retargeting the type import:

- upstream `export type { PdfLocation, SourceLocation } from './text-mapper'`
  → `from './types'`
- upstream `import type { PdfLocation, SourceLocation } from './text-mapper'`
  → `from './types'`

`synctex-query-result.ts` has the same single import retarget. No logic was
modified.

`types.ts` is a hand-extracted, type-only subset of upstream
`src/synctex/text-mapper.ts`. Only the interfaces are kept. The upstream
`TextMapper` class in that file is **deliberately excluded**: it maps PDF text
back to source by matching text content, which this project forbids as a
SyncTeX substitute. SyncTeX navigation must come from the `.synctex` mapping
alone.

## Upgrading

Re-copy both files at a new pinned commit, re-apply the two import rewrites,
re-run `frontend/src/lib/synctex/synctex-parser.test.ts`, and update this file.
