import browserEngineManifest from '@/lib/latex/browser-engine-manifest.json'

/**
 * Last successful compile per project + compiler + resource profile, used only
 * for the in-progress estimate. It is a real local measurement, never a guess.
 */
export interface CompileHistoryEntry {
  totalMs: number
  savedAt: number
}

const STORAGE_KEY = 'papersage-compile-history-v1'
/** A month-old number on a different network is worse than no estimate. */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const MAX_ENTRIES = 20

export function compileHistoryKey(projectId: string, compiler: string, resourceProfile: string): string {
  return `${projectId}\0${compiler}\0${resourceProfile}\0${browserEngineManifest.engineVersion}`
}

function readAll(): Record<string, CompileHistoryEntry> {
  if (typeof localStorage === 'undefined') return {}
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' ? parsed as Record<string, CompileHistoryEntry> : {}
  } catch {
    return {}
  }
}

export function readCompileHistory(key: string): CompileHistoryEntry | null {
  const entry = readAll()[key]
  if (!entry || typeof entry.totalMs !== 'number' || entry.totalMs <= 0) return null
  if (Date.now() - entry.savedAt > MAX_AGE_MS) return null
  return entry
}

export function saveCompileHistory(key: string, totalMs: number): void {
  if (typeof localStorage === 'undefined' || !Number.isFinite(totalMs) || totalMs <= 0) return
  try {
    const now = Date.now()
    const entries = Object.entries(readAll())
      .filter(([, entry]) => entry && now - entry.savedAt <= MAX_AGE_MS)
      .sort((left, right) => right[1].savedAt - left[1].savedAt)
      .slice(0, MAX_ENTRIES - 1)
    const next = Object.fromEntries(entries)
    next[key] = { totalMs: Math.round(totalMs), savedAt: now }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // History only powers an estimate; a full quota must not affect compiling.
  }
}
