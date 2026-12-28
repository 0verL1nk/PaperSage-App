import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useAutoSave } from '../use-auto-save'
import { UserFacingError } from '@/services/errors'
import { GuestFileChangedError } from '@/services/guest-local-workspace'

function createMockMutation() {
  return {
    mutate: vi.fn(),
    mutateAsync: vi.fn().mockResolvedValue(undefined),
    isPending: false,
  }
}

function deferred() {
  let resolve!: () => void
  let reject!: (reason: Error) => void
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('useAutoSave', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('saves after debounce delay', () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    result.current.setActiveFile('main.tex')
    result.current.onChange('new content')

    expect(mutation.mutateAsync).not.toHaveBeenCalled()

    act(() => { vi.advanceTimersByTime(1500) })

    expect(mutation.mutateAsync).toHaveBeenCalledWith({
      filePath: 'main.tex',
      content: 'new content',
    })
  })

  it('does not save identical content', () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    result.current.setActiveFile('main.tex')
    result.current.onChange('same')
    act(() => { vi.advanceTimersByTime(1500) })
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(1)

    // Server responds with same content
    result.current.applyServerContent('same')

    // Change to same content again
    result.current.onChange('same')
    act(() => { vi.advanceTimersByTime(1500) })
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(1) // not called again
  })

  // --- Bug 1: File switch race condition ---

  it('does NOT save old content to new file after switching', () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    result.current.setActiveFile('A.tex')
    result.current.onChange('content of A')

    // Switch to B before auto-save fires
    act(() => { result.current.switchFile('B.tex') })

    // Advance past auto-save delay — stale timer should NOT fire for A
    act(() => { vi.advanceTimersByTime(2000) })

    // Should have saved A's content to A.tex (on switch), not to B.tex
    expect(mutation.mutateAsync).toHaveBeenCalledWith({
      filePath: 'A.tex',
      content: 'content of A',
    })
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(1)
    // No save to B.tex with A's content
    expect(mutation.mutateAsync).not.toHaveBeenCalledWith(
      expect.objectContaining({ filePath: 'B.tex', content: 'content of A' }),
    )
  })

  // --- Bug 2: Auto-save overwrites later edits ---

  it('saves LATEST content, not the content at schedule time', () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    result.current.setActiveFile('main.tex')

    // First edit triggers debounced save
    result.current.onChange('edit 1')

    // User continues editing before timer fires
    result.current.onChange('edit 2')
    result.current.onChange('edit 3 — final')

    // Auto-save fires — should save the latest content
    act(() => { vi.advanceTimersByTime(1500) })

    expect(mutation.mutateAsync).toHaveBeenCalledWith({
      filePath: 'main.tex',
      content: 'edit 3 — final',
    })
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(1)
  })

  it('saves correctly when edits happen between two auto-saves', async () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    result.current.setActiveFile('main.tex')
    result.current.onChange('first batch')

    // First auto-save fires
    await act(async () => { vi.advanceTimersByTime(1500) })
    expect(mutation.mutateAsync).toHaveBeenCalledWith({
      filePath: 'main.tex',
      content: 'first batch',
    })

    // User edits again
    result.current.onChange('second batch')

    // Second auto-save should save the new content
    await act(async () => { vi.advanceTimersByTime(1500) })
    expect(mutation.mutateAsync).toHaveBeenCalledWith({
      filePath: 'main.tex',
      content: 'second batch',
    })
  })

  it('applyServerContent returns true and sets content when no local edits', () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    const applied = result.current.applyServerContent('server content')

    expect(applied).toBe(true)
    expect(result.current.getContent()).toBe('server content')
  })

  it('applyServerContent returns false when user has local edits', () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    result.current.onChange('my local edit')
    const applied = result.current.applyServerContent('server content')

    expect(applied).toBe(false)
    // Content stays as local edit, not overwritten by server
    expect(result.current.getContent()).toBe('my local edit')
  })

  it('accepts server content after a successful save so applied comments refresh the editor', async () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    result.current.setActiveFile('main.tex')
    result.current.onChange('local draft')
    await act(async () => { vi.advanceTimersByTime(1500) })

    expect(result.current.applyServerContent('server content after apply')).toBe(true)
    expect(result.current.getContent()).toBe('server content after apply')
  })

  it('saveNow immediately saves and clears timer', async () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    result.current.setActiveFile('main.tex')
    result.current.onChange('urgent save')

    // SaveNow bypasses debounce
    await act(async () => { await result.current.saveNow() })

    expect(mutation.mutateAsync).toHaveBeenCalledWith({
      filePath: 'main.tex',
      content: 'urgent save',
    })

    // Timer should be cleared — no double save
    act(() => { vi.advanceTimersByTime(2000) })
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(1)
  })

  it('no-ops saveNow when content matches last saved', async () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    result.current.setActiveFile('main.tex')
    result.current.applyServerContent('already saved')

    await act(async () => { await result.current.saveNow() })

    expect(mutation.mutateAsync).not.toHaveBeenCalled()
  })

  it('waits for a pending debounced save before resolving saveNow', async () => {
    const pending = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockReturnValue(pending.promise)
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('edited')
    act(() => { vi.advanceTimersByTime(1500) })

    const finished = vi.fn()
    const saving = result.current.saveNow().then(finished)
    await act(async () => { await Promise.resolve() })
    const completedWhilePending = finished.mock.calls.length
    await act(async () => { pending.resolve(); await saving })

    expect(completedWhilePending).toBe(0)
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(1)
  })

  it('persists final content only after an earlier save settles', async () => {
    const earlier = deferred()
    const final = deferred()
    let persisted = ''
    const mutation = createMockMutation()
    mutation.mutateAsync.mockImplementation(({ content }) =>
      (content === 'earlier' ? earlier.promise : final.promise).then(() => { persisted = content }),
    )
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('earlier')
    act(() => { vi.advanceTimersByTime(1500) })
    result.current.onChange('final')
    const saving = result.current.saveNow()
    await act(async () => { await Promise.resolve() })
    const callsBeforeEarlierSettled = mutation.mutateAsync.mock.calls.map(([args]) => args.content)
    await act(async () => { earlier.resolve(); await Promise.resolve() })
    await act(async () => { final.resolve(); await saving })

    expect(callsBeforeEarlierSettled).toEqual(['earlier'])
    expect(mutation.mutateAsync.mock.calls.map(([args]) => args.content)).toEqual(['earlier', 'final'])
    expect(persisted).toBe('final')
  })

  it('saves a reverted edit after the older write settles', async () => {
    const earlier = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockImplementation(({ content }) => content === 'intermediate' ? earlier.promise : Promise.resolve())
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.applyServerContent('original')
    result.current.onChange('intermediate')
    act(() => { vi.advanceTimersByTime(1500) })
    result.current.onChange('original')
    const saving = result.current.saveNow()
    await act(async () => { earlier.resolve(); await saving })

    expect(mutation.mutateAsync.mock.calls.map(([args]) => args.content)).toEqual(['intermediate', 'original'])
  })

  it('rejects saveNow when an earlier debounced save failed', async () => {
    const pending = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockReturnValue(pending.promise)
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('unsaved')
    act(() => { vi.advanceTimersByTime(1500) })
    await act(async () => { pending.reject(new Error('disk full')); await Promise.resolve() })

    await expect(result.current.saveNow()).rejects.toThrow('disk full')
  })

  it('retries a displayed autosave failure once and shares the in-flight write with saveNow', async () => {
    const mutation = createMockMutation()
    const pending = deferred()
    mutation.mutateAsync.mockRejectedValueOnce(new Error('full')).mockReturnValueOnce(pending.promise)
    const { result } = renderHook(() => useAutoSave(mutation))
    const displayed = { filePath: 'main.tex', content: 'draft' }
    result.current.setActiveFile(displayed.filePath)
    result.current.onChange(displayed.content)
    await vi.advanceTimersByTimeAsync(1500)

    result.current.retryFailedSave(displayed)
    result.current.retryFailedSave(displayed)
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(2)
    expect(mutation.mutateAsync).toHaveBeenLastCalledWith(displayed)
    const saving = result.current.saveNow()
    pending.resolve()
    await expect(saving).resolves.toBeUndefined()
    result.current.retryFailedSave(displayed)
    await expect(result.current.saveNow()).resolves.toBeUndefined()
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(2)
  })

  it('keeps a guest draft bound to the row read with its text across retries, refreshes and switches', async () => {
    const mutation = createMockMutation()
    mutation.mutateAsync.mockRejectedValue(new Error('full'))
    const { result } = renderHook(() => useAutoSave(mutation))
    const filePath = 'chapter.tex'
    const source = { projectId: 'paper', fileId: 'original', path: filePath, baseContent: 'initial' }
    const replacement = { ...source, fileId: 'replacement' }
    result.current.setActiveFile(filePath)
    result.current.applyServerContent('initial', false, source)
    result.current.onChange('changed')
    await vi.advanceTimersByTimeAsync(1500)
    expect(result.current.applyServerContent('changed', false, replacement)).toBe(false)
    const failed = { filePath, content: 'changed', guestSource: source }
    result.current.retryFailedSave({ ...failed, guestSource: replacement })
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(1)
    result.current.retryFailedSave(failed)
    await vi.advanceTimersByTimeAsync(0)
    result.current.onChange('updated')
    await vi.advanceTimersByTimeAsync(1500)
    await expect(result.current.saveNow()).rejects.toThrow('full')
    await expect(result.current.saveNow()).rejects.toThrow('full')
    result.current.switchFile('notes.tex')
    await vi.advanceTimersByTimeAsync(0)
    result.current.switchFile(filePath)
    expect(result.current.applyServerContent('new file', false, replacement)).toBe(false)
    expect(result.current.getContent()).toBe('updated')
    expect(mutation.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
      failed, failed, ...Array(3).fill({ ...failed, content: 'updated' }),
    ])
  })

  it('does not silently adopt a refreshed row with identical text while the file stays open', async () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))
    const source = { projectId: 'paper', fileId: 'original', path: 'chapter.tex', baseContent: 'same' }
    const replacement = { ...source, fileId: 'replacement' }
    result.current.setActiveFile(source.path)
    result.current.applyServerContent('same', false, source)
    expect(result.current.applyServerContent('same', false, replacement)).toBe(false)
    result.current.onChange('edit')
    await result.current.saveNow()
    expect(mutation.mutateAsync).toHaveBeenCalledWith({ filePath: source.path, content: 'edit', guestSource: source })
    result.current.switchFile('notes.tex')
    result.current.switchFile(source.path)
    expect(result.current.applyServerContent('same', false, replacement)).toBe(true)
  })

  it('binds the source before a queued write starts and never clears another file with equal text', async () => {
    const pending = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('blocked'))
    const { result } = renderHook(() => useAutoSave(mutation))
    const a = { projectId: 'paper', fileId: 'a', path: 'a.tex', baseContent: 'one' }
    const b = { projectId: 'paper', fileId: 'b', path: 'b.tex', baseContent: 'two' }
    result.current.setActiveFile(a.path)
    result.current.applyServerContent('one', false, a)
    result.current.onChange('same')
    result.current.switchFile(b.path)
    result.current.applyServerContent('two', false, b)
    result.current.onChange('same')
    await vi.advanceTimersByTimeAsync(1500)
    pending.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(result.current.applyServerContent('different', false, { ...b, fileId: 'new' })).toBe(false)
    expect(result.current.getContent()).toBe('same')
    expect(mutation.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
      { filePath: a.path, content: 'same', guestSource: a },
      { filePath: b.path, content: 'same', guestSource: b },
    ])
  })

  it('advances a queued guest edit only from its own successful write, even after switching back', async () => {
    const pending = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockReturnValueOnce(pending.promise)
    const { result } = renderHook(() => useAutoSave(mutation))
    const source = { projectId: 'project', fileId: 'item', path: 'draft.tex', baseContent: 'start' }
    result.current.setActiveFile(source.path)
    result.current.applyServerContent('start', false, source)
    result.current.onChange('first')
    await vi.advanceTimersByTimeAsync(1500)
    result.current.onChange('second')
    result.current.switchFile('notes.tex')
    result.current.switchFile(source.path)
    expect(result.current.applyServerContent('other', false, { ...source, baseContent: 'other' })).toBe(false)
    result.current.onChange('third')
    pending.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(result.current.getContent()).toBe('third')
    await result.current.saveNow()
    await result.current.saveNow()
    const submitted = mutation.mutateAsync.mock.calls.map(([input]) => [input.guestSource.baseContent, input.content])
    expect(submitted).toEqual([['start', 'first'], ['first', 'second'], ['second', 'third']])
  })

  it('keeps the original guest base through a failed queued save, retry, and preflight', async () => {
    const pending = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockReturnValueOnce(pending.promise).mockRejectedValue(new GuestFileChangedError('content'))
    const { result } = renderHook(() => useAutoSave(mutation))
    const source = { projectId: 'project', fileId: 'one', path: 'one.tex', baseContent: '' }
    result.current.setActiveFile(source.path)
    result.current.applyServerContent('', false, source)
    result.current.onChange('one')
    await vi.advanceTimersByTimeAsync(1500)
    result.current.onChange('two')
    await vi.advanceTimersByTimeAsync(1500)
    await act(async () => {
      pending.reject(new Error('quota'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.guestConflicts[0]?.content).toBe('two')
    expect(result.current.applyServerContent('other', false, { ...source, baseContent: 'other' })).toBe(false)
    result.current.onChange('latest')
    await act(async () => {
      result.current.retryFailedSave(result.current.guestConflicts[0])
      await expect(result.current.saveNow()).rejects.toThrow(/其他页面/)
    })
    expect(result.current.getContent()).toBe('latest')
    expect(mutation.mutateAsync.mock.calls.map(([input]) => input.guestSource.baseContent)).toEqual(['', '', ''])
    expect(result.current.guestConflicts[0]?.content).toBe('latest')
  })

  it('retains a fresh failure for preflight checks and retries the latest local edit', async () => {
    const mutation = createMockMutation()
    mutation.mutateAsync.mockRejectedValueOnce(new Error('full')).mockRejectedValueOnce(new Error('still full'))
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('first')
    await vi.advanceTimersByTimeAsync(1500)
    result.current.onChange('latest')
    result.current.retryFailedSave({ filePath: 'main.tex', content: 'first' })
    await vi.advanceTimersByTimeAsync(2000)

    expect(mutation.mutateAsync).toHaveBeenLastCalledWith({ filePath: 'main.tex', content: 'latest' })
    await expect(result.current.saveNow()).rejects.toThrow('still full')
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(2)
    expect(result.current.applyServerContent('old')).toBe(false)
    expect(result.current.getContent()).toBe('latest')
    result.current.retryFailedSave({ filePath: 'main.tex', content: 'latest' })
    await expect(result.current.saveNow()).resolves.toBeUndefined()
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(3)
  })

  it('rejects stale retry targets and leaves another file’s failure for the next preflight', async () => {
    const mutation = createMockMutation()
    mutation.mutateAsync.mockRejectedValueOnce(new Error('A failed')).mockRejectedValueOnce(new Error('B failed'))
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('A.tex')
    result.current.onChange('same draft')
    result.current.switchFile('B.tex')
    result.current.onChange('same draft')
    await vi.advanceTimersByTimeAsync(1500)

    result.current.retryFailedSave({ filePath: 'A.tex', content: 'same draft' })
    result.current.retryFailedSave({ filePath: 'B.tex', content: 'stale' })
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(2)
    result.current.retryFailedSave({ filePath: 'B.tex', content: 'same draft' })
    await vi.advanceTimersByTimeAsync(0)
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(3)
    expect(mutation.mutateAsync).toHaveBeenLastCalledWith({ filePath: 'B.tex', content: 'same draft' })
    result.current.switchFile('A.tex')
    await expect(result.current.saveNow()).rejects.toThrow('A failed')
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(3)
    expect(result.current.getContent()).toBe('same draft')
  })

  it('reports a pending failure even if a newer queued save succeeds', async () => {
    const earlier = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockImplementation(({ content }) => content === 'earlier' ? earlier.promise : Promise.resolve())
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('earlier')
    act(() => { vi.advanceTimersByTime(1500) })
    result.current.onChange('newer')
    act(() => { vi.advanceTimersByTime(1500) })
    const saving = result.current.saveNow()
    const resultPromise = saving.then(() => null, (reason: unknown) => reason)
    await act(async () => { earlier.reject(new Error('temporary failure')); await resultPromise })

    await expect(resultPromise).resolves.toEqual(expect.objectContaining({ message: expect.stringContaining('temporary failure') }))
    await expect(result.current.saveNow()).resolves.toBeUndefined()
  })

  it('rejects saveNow when its immediate save fails', async () => {
    const mutation = createMockMutation()
    mutation.mutateAsync.mockRejectedValue(new Error('network error'))
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('unsaved')

    await expect(result.current.saveNow()).rejects.toThrow('network error')
  })

  it('waits for a previous file save after switching files', async () => {
    const pending = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockReturnValue(pending.promise)
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('A.tex')
    result.current.onChange('A edit')
    act(() => { result.current.switchFile('B.tex') })
    result.current.applyServerContent('B content')

    const finished = vi.fn()
    const saving = result.current.saveNow().then(finished)
    await act(async () => { await Promise.resolve() })
    const completedWhilePending = finished.mock.calls.length
    await act(async () => { pending.resolve(); await saving })

    expect(completedWhilePending).toBe(0)
    expect(mutation.mutateAsync).toHaveBeenCalledWith({ filePath: 'A.tex', content: 'A edit' })
  })

  it('reports a failed previous-file save after switching files', async () => {
    const pending = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockReturnValue(pending.promise)
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('A.tex')
    result.current.onChange('A edit')
    act(() => { result.current.switchFile('B.tex') })
    result.current.applyServerContent('B content')
    await act(async () => { pending.reject(new Error('disk full')); await Promise.resolve() })

    await expect(result.current.saveNow()).rejects.toThrow(/A\.tex.*disk full/)
  })

  it('also saves edits made while saveNow is waiting', async () => {
    const pending = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockImplementation(({ content }) => content === 'earlier' ? pending.promise : Promise.resolve())
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('earlier')
    act(() => { vi.advanceTimersByTime(1500) })
    const saving = result.current.saveNow()
    result.current.onChange('during wait')
    await act(async () => { pending.resolve(); await saving })

    expect(mutation.mutateAsync.mock.calls.map(([args]) => args.content)).toEqual(['earlier', 'during wait'])
  })

  it('saves newer edits after a pending failure but still reports the failure', async () => {
    const pending = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockReturnValueOnce(pending.promise).mockResolvedValue(undefined)
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('earlier')
    act(() => { vi.advanceTimersByTime(1500) })
    const saving = result.current.saveNow().then(() => null, (reason: unknown) => reason)
    result.current.onChange('newer')
    await act(async () => { pending.reject(new Error('temporary failure')); await saving })

    await expect(saving).resolves.toEqual(expect.objectContaining({ message: expect.stringContaining('temporary failure') }))
    expect(mutation.mutateAsync.mock.calls.map(([args]) => args.content)).toEqual(['earlier', 'newer'])
    await expect(result.current.saveNow()).resolves.toBeUndefined()
  })

  it('keeps a reverted draft when its last queued save fails', async () => {
    const earlier = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync
      .mockReturnValueOnce(earlier.promise)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValue(undefined)
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('A.tex')
    result.current.onChange('one')
    act(() => { vi.advanceTimersByTime(1500) })
    result.current.onChange('two')
    act(() => { vi.advanceTimersByTime(1500) })
    result.current.onChange('one')
    act(() => { vi.advanceTimersByTime(1500) })
    const saving = result.current.saveNow().then(() => null, (reason: unknown) => reason)
    await act(async () => { earlier.resolve(); await saving })
    await expect(saving).resolves.toEqual(expect.objectContaining({ message: expect.stringContaining('disk full') }))

    act(() => { result.current.switchFile('B.tex') })
    result.current.applyServerContent('B content')
    act(() => { result.current.switchFile('A.tex') })
    expect(result.current.getContent()).toBe('one')
    await expect(result.current.saveNow()).resolves.toBeUndefined()
  })

  it('allows a failed active-file save to be retried', async () => {
    const mutation = createMockMutation()
    mutation.mutateAsync.mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined)
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('unsaved')

    await expect(result.current.saveNow()).rejects.toThrow('disk full')
    await expect(result.current.saveNow()).resolves.toBeUndefined()
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(2)
    expect(mutation.mutateAsync).toHaveBeenLastCalledWith({ filePath: 'main.tex', content: 'unsaved' })
  })

  it('restores a failed previous-file draft when returning to it', async () => {
    const pending = deferred()
    const mutation = createMockMutation()
    mutation.mutateAsync.mockReturnValueOnce(pending.promise).mockResolvedValue(undefined)
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('A.tex')
    result.current.onChange('A unsaved draft')
    act(() => { result.current.switchFile('B.tex') })
    result.current.applyServerContent('B content')
    await act(async () => { pending.reject(new Error('disk full')); await Promise.resolve() })
    await expect(result.current.saveNow()).rejects.toThrow(/A\.tex.*disk full/)

    act(() => { result.current.switchFile('A.tex') })
    expect(result.current.getContent()).toBe('A unsaved draft')
    expect(result.current.applyServerContent('A stale server content')).toBe(false)
    await expect(result.current.saveNow()).resolves.toBeUndefined()
    expect(mutation.mutateAsync).toHaveBeenLastCalledWith({ filePath: 'A.tex', content: 'A unsaved draft' })
  })

  it('no-ops saveNow when no active file', async () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))

    result.current.onChange('orphan content')

    await act(async () => { await result.current.saveNow() })

    expect(mutation.mutateAsync).not.toHaveBeenCalled()
  })

  it('force-applies restored content and drops local drafts', () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('local draft')

    // 不带 force 时，有未保存改动就拒绝覆盖。
    expect(result.current.applyServerContent('restored')).toBe(false)
    expect(result.current.applyServerContent('restored', true)).toBe(true)
    expect(result.current.getContent()).toBe('restored')

    // 草稿已清空，随后的自动保存不会再写回旧内容。
    act(() => { vi.advanceTimersByTime(1500) })
    expect(mutation.mutateAsync).not.toHaveBeenCalled()
  })

  it('discardLocalEdits clears pending drafts before a refetch', () => {
    const mutation = createMockMutation()
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('local draft')

    act(() => { result.current.discardLocalEdits() })
    act(() => { vi.advanceTimersByTime(1500) })

    expect(mutation.mutateAsync).not.toHaveBeenCalled()
  })

  it('surfaces a user-facing save error verbatim and keeps the draft', async () => {
    const mutation = createMockMutation()
    mutation.mutateAsync.mockRejectedValue(new UserFacingError('稿件已在其他位置更新，请重新加载后再保存'))
    const { result } = renderHook(() => useAutoSave(mutation))
    result.current.setActiveFile('main.tex')
    result.current.onChange('draft')

    await expect(result.current.saveNow()).rejects.toThrow('稿件已在其他位置更新，请重新加载后再保存')
    expect(result.current.getContent()).toBe('draft')
  })
})
