/**
 * Type-only subset of corca-ai/wasmtex `src/synctex/text-mapper.ts`.
 *
 * Only the shapes the parser and query helpers reference are vendored. The
 * upstream `TextMapper` class in that file maps PDF text back to source lines by
 * matching text content — an approximation the project forbids as a SyncTeX
 * substitute, so it must not be reachable from this module.
 */

export interface TextMapperPage {
  getTextContent(): Promise<{
    readonly items: readonly (TextMapperItem | { readonly type: string })[]
  }>
  getViewport(options: { scale: number }): {
    convertToViewportPoint(x: number, y: number): readonly number[]
  }
}

export interface TextMapperItem {
  readonly str: string
  readonly transform: readonly number[]
  readonly width: number
  readonly height: number
}

export interface SourceLocation {
  file: string
  line: number
}

export interface PdfLocation {
  page: number
  x: number
  y: number
  width: number
  height: number
}
