import { afterEach, describe, expect, it, vi } from 'vitest'

import { compileHistoryKey, readCompileHistory, saveCompileHistory } from './compile-history'

describe('compile history', () => {
  afterEach(() => {
    vi.useRealTimers()
    localStorage.clear()
  })

  it('keys history by project, compiler and resource profile', () => {
    expect(compileHistoryKey('p1', 'xelatex', 'profile-a'))
      .not.toBe(compileHistoryKey('p1', 'xelatex', 'profile-b'))
    expect(compileHistoryKey('p1', 'xelatex', 'profile-a'))
      .not.toBe(compileHistoryKey('p1', 'pdflatex', 'profile-a'))
    expect(compileHistoryKey('p1', 'xelatex', 'profile-a'))
      .not.toBe(compileHistoryKey('p2', 'xelatex', 'profile-a'))
  })

  it('round-trips the last total and drops history older than a month', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-06T12:00:00Z'))
    const key = compileHistoryKey('p1', 'xelatex', 'profile-a')

    saveCompileHistory(key, 754_000)
    expect(readCompileHistory(key)).toMatchObject({ totalMs: 754_000 })

    vi.setSystemTime(new Date('2027-02-01T12:00:00Z'))
    expect(readCompileHistory(key)).toBeNull()
  })

  it('ignores corrupt storage instead of breaking the compile', () => {
    const key = compileHistoryKey('p1', 'xelatex', 'profile-a')
    saveCompileHistory(key, 10_000)
    for (const storageKey of Object.keys(localStorage)) localStorage.setItem(storageKey, 'not json')

    expect(readCompileHistory(key)).toBeNull()
  })
})
