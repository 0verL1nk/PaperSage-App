import { SynctexParser, type SynctexData } from './upstream/synctex-parser'
import type { PdfLocation } from './upstream/types'

export type { PdfLocation }

/**
 * Lazy, immutable view over one compile's `.synctex` mapping.
 *
 * Everything here is driven by the real SyncTeX output. There is deliberately no
 * text-content fallback: when the mapping has no answer, the caller must tell the
 * user rather than approximate one.
 */

export type SynctexForwardOutcome =
  | { kind: 'found'; page: number; regions: PdfLocation[]; matchedLine: number }
  /** The file exists in the project but took no part in this compile. */
  | { kind: 'file-not-compiled' }
  /** The file was compiled, but this line produced no position (blank/comment/macro-only). */
  | { kind: 'line-not-found' }

export type SynctexInverseOutcome =
  | { kind: 'found'; file: string; line: number; region: PdfLocation }
  /** Nothing mapped at that point, or only non-project (package/generated) content. */
  | { kind: 'no-match' }

export interface SynctexNavigation {
  forward(file: string, line: number): SynctexForwardOutcome
  inverse(page: number, x: number, y: number, isProjectFile: (path: string) => boolean): SynctexInverseOutcome
}

/** Project file paths are stored relative to the project root, POSIX-style. */
export function normalizeProjectPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '')
}

function hasInput(data: SynctexData, file: string): boolean {
  for (const name of data.inputs.values()) {
    if (name === file || name.endsWith(`/${file}`)) return true
  }
  return false
}

function navigation(data: SynctexData, parser: SynctexParser): SynctexNavigation {
  return {
    forward(file, line) {
      const target = normalizeProjectPath(file)
      const match = parser.forwardLookupDetailed(data, target, line)
      if (!match || match.regions.length === 0) {
        return hasInput(data, target) ? { kind: 'line-not-found' } : { kind: 'file-not-compiled' }
      }
      return {
        kind: 'found',
        page: match.regions[0].page,
        regions: match.regions,
        matchedLine: match.source.line,
      }
    },
    inverse(page, x, y, isProjectFile) {
      const match = parser.inverseLookupDetailed(data, page, x, y, {
        acceptSource: (source) => isProjectFile(normalizeProjectPath(source.file)),
      })
      if (!match) return { kind: 'no-match' }
      return {
        kind: 'found',
        file: normalizeProjectPath(match.source.file),
        line: match.source.line,
        region: match.region,
      }
    },
  }
}

// Keyed by the byte array itself: a new compile installs a new array, so a stale
// index can never be handed to a PDF from a different build, and the old index
// and its parsed tree become collectable with no manual invalidation.
const cache = new WeakMap<Uint8Array, Promise<SynctexNavigation>>()

export function getSynctexNavigation(
  bytes: Uint8Array,
  options: { signal?: AbortSignal } = {},
): Promise<SynctexNavigation> {
  const cached = cache.get(bytes)
  if (cached) return cached
  const parser = new SynctexParser()
  const pending = parser.parse(bytes, { signal: options.signal })
    .then((data) => navigation(data, parser))
    .catch((error: unknown) => {
      cache.delete(bytes)
      throw error
    })
  cache.set(bytes, pending)
  return pending
}
