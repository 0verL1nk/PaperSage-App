import { describe, expect, it, vi } from 'vitest'
import { writingLayout } from '../writing-layout'

describe('writing workspace sizing', () => {
  it.each([1440, 1706])('keeps half the %i viewport for writing with navigation expanded', (viewport) => {
    const width = viewport - 236 - 68
    for (const pane of ['files', 'ai', 'comments', 'preview'] as const) {
      const { layout } = writingLayout(width, pane, null, {})
      expect(layout.editor * (width - 4) / 100).toBeGreaterThanOrEqual(viewport / 2)
      expect(Object.keys(layout)).toHaveLength(2)
      if (pane === 'ai') expect(layout.sidebar * (width - 4) / 100).toBeGreaterThanOrEqual(340)
    }
  })

  it('respects legacy percentages without allocating a dormant column', () => {
    const saved = { sidebar: 22, editor: 40, comments: 17, preview: 21 }
    expect(writingLayout(1300, 'files', null, saved).layout).toEqual({ sidebar: 22, editor: 78 })
    expect(writingLayout(1300, 'ai', null, saved).layout.sidebar).toBeGreaterThan(22)
    expect(writingLayout(1300, null, null, saved).layout).toEqual({ editor: 100 })
    expect(writingLayout(1300, 'files', null, { sidebar: NaN }).layout.editor).toBeGreaterThan(50)
  })

  it('restores a pinned split after narrowing, without shrinking the active tool below its minimum', () => {
    const saved = { ai: 29, preview: 30 }
    const wide = () => writingLayout(1400, 'preview', 'ai', saved).layout
    expect(wide()).toEqual({ sidebar: 29, editor: 41, preview: 30 })
    expect(Object.keys(wide())).toEqual(['sidebar', 'editor', 'preview'])
    const small = writingLayout(775, 'preview', 'ai', saved).layout
    expect(small.sidebar).toBeUndefined()
    expect(small.preview * 771 / 100).toBeGreaterThanOrEqual(280)
    expect(wide()).toEqual({ sidebar: 29, editor: 41, preview: 30 })
    expect(Object.keys(wide())).toEqual(['sidebar', 'editor', 'preview'])
  })
})

describe('Monaco view teardown', () => {
  it('settles pending highlight work before dispose without drawing into the next view', async () => {
    const { finishPendingHighlight } = await import('../writing-editor-session')
    const { Delayer } = await vi.importActual<{
      Delayer: new (delay: number) => {
        trigger: (task: () => void) => Promise<void>
        dispose: () => void
      }
    }>('monaco-editor/esm/vs/base/common/async.js')
    const runDelayer = new Delayer(0)
    const draw = vi.fn()
    await runDelayer.trigger(draw)
    expect(draw).toHaveBeenCalledOnce()
    const pending = runDelayer.trigger(draw)
    finishPendingHighlight({ wordHighlighter: { runDelayer } })
    runDelayer.dispose()
    await expect(pending).resolves.toBeUndefined()
    expect(draw).toHaveBeenCalledOnce()
  })
})
