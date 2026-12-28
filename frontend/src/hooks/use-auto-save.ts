import { useCallback, useMemo, useRef, useState } from 'react'
import { UserFacingError } from '@/services/errors'
import { committedGuestSource, GuestFileChangedError, type GuestFileSource } from '@/services/guest-local-workspace'

const AUTO_SAVE_DELAY_MS = 1500

export interface SaveInput {
  filePath: string
  content: string
  guestSource?: GuestFileSource
}

function sameGuestSource(a?: GuestFileSource, b?: GuestFileSource) {
  return a?.fileId === b?.fileId && a?.projectId === b?.projectId && a?.path === b?.path
}

interface SaveMutation {
  mutateAsync: (args: SaveInput) => Promise<unknown>
}

export interface AutoSaveHandle {
  /** Record an editor content change and schedule a debounced save. */
  onChange: (content: string) => void
  /** Immediately save current content (used by Ctrl+S and pre-compile). */
  saveNow: () => Promise<void>
  /** Retry only the failure shown in the active file's error banner. */
  retryFailedSave: (displayed: SaveInput) => void
  /** Switch active file: saves pending changes first, then resets state. */
  switchFile: (filePath: string | null) => void
  /** Keep displaced drafts reachable even after a successful save in another file. */
  guestConflicts: readonly (SaveInput & { error: Error })[]
  /** Apply server content to refs — returns true if applied. */
  applyServerContent: (content: string, force?: boolean, guestSource?: GuestFileSource) => boolean
  /** Drop all unsaved local drafts (used after a server-side restore). */
  discardLocalEdits: () => void
  /** Current editor content from ref. */
  getContent: () => string
  /** Set the active file path (called during init). */
  setActiveFile: (filePath: string) => void
}

interface SaveFailure extends SaveInput {
  error: Error
  reported: boolean
}

export function useAutoSave(saveMutation: SaveMutation): AutoSaveHandle {
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savedContentRef = useRef(new Map<string, SaveInput>())
  const draftsRef = useRef(new Map<string, string>())
  const failuresRef = useRef(new Map<string, SaveFailure>())
  const [guestConflicts, setGuestConflicts] = useState<SaveFailure[]>([])
  const syncConflicts = useCallback(() => {
    setGuestConflicts([...failuresRef.current.values()].filter((failure) => failure.error instanceof GuestFileChangedError))
  }, [])
  const queuedContentRef = useRef(new Map<string, SaveInput>())
  const queueRef = useRef<Promise<void> | null>(null)
  const saveNowRef = useRef<Promise<void> | null>(null)
  const flushFailureRef = useRef<Error | null>(null)
  const localEditsRef = useRef<string | null>(null)
  const activeFilePathRef = useRef<string | null>(null)
  const editorContentRef = useRef('')

  const queueSave = useCallback((filePath: string, content: string, force = false) => {
    const queued = queuedContentRef.current.get(filePath)
    if (queued?.content === content) return
    const saved = savedContentRef.current.get(filePath)
    if (!force && !queued && !failuresRef.current.has(filePath) && content === (saved?.content ?? '')) {
      if (draftsRef.current.get(filePath) === content) draftsRef.current.delete(filePath)
      return
    }

    // Bind at enqueue time, before another file can become active or a query can refetch.
    const entry: SaveInput = saved?.guestSource ? { filePath, content, guestSource: saved.guestSource } : { filePath, content }
    queuedContentRef.current.set(filePath, entry)
    const write = () => {
      // While this draft is queued, only an earlier successful write from
      // this editor can advance its base. Never re-read storage to rebase.
      if (queued && entry.guestSource) {
        const confirmed = savedContentRef.current.get(filePath)?.guestSource
        if (confirmed && sameGuestSource(confirmed, entry.guestSource)) entry.guestSource = confirmed
      }
      return saveMutation.mutateAsync(entry)
    }
    // Serialize writes so an older request cannot overwrite a newer one.
    let request: Promise<unknown>
    try {
      request = queueRef.current ? queueRef.current.then(write) : write()
    } catch (error) {
      request = Promise.reject(error)
    }
    const operation = request.then(
      () => {
        savedContentRef.current.set(filePath, entry.guestSource
          ? { ...entry, guestSource: committedGuestSource(entry.guestSource, content) }
          : entry)
        if (failuresRef.current.delete(filePath) && entry.guestSource) syncConflicts()
        if (queuedContentRef.current.get(filePath) === entry && draftsRef.current.get(filePath) === content) {
          draftsRef.current.delete(filePath)
          // An earlier write must not clear a later draft or another file with equal text.
          if (activeFilePathRef.current === filePath && localEditsRef.current === content) localEditsRef.current = null
        }
      },
      (reason: unknown) => {
        // 已是给用户看的中文（如「稿件已在其他位置更新」）就原样透出；
        // 其余错误保留文件路径等上下文。草稿不清，重试时仍以它为准。
        const error = reason instanceof UserFacingError
          ? reason
          : new Error(`Could not save ${filePath}: ${reason instanceof Error ? reason.message : String(reason)}. Reopen the file and save it before continuing.`)
        failuresRef.current.set(filePath, { ...entry, error, reported: false })
        if (error instanceof GuestFileChangedError || saved?.guestSource) syncConflicts()
        if (saveNowRef.current && !flushFailureRef.current) flushFailureRef.current = error
      },
    )
    queueRef.current = operation
    void operation.then(() => {
      if (queueRef.current === operation) queueRef.current = null
      if (queuedContentRef.current.get(filePath) === entry) queuedContentRef.current.delete(filePath)
    })
  }, [saveMutation, syncConflicts])

  const scheduleAutoSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null
      const filePath = activeFilePathRef.current
      const content = localEditsRef.current ?? editorContentRef.current
      if (filePath) queueSave(filePath, content)
    }, AUTO_SAVE_DELAY_MS)
  }, [queueSave])

  const onChange = useCallback((content: string) => {
    localEditsRef.current = content
    editorContentRef.current = content
    if (activeFilePathRef.current) draftsRef.current.set(activeFilePathRef.current, content)
    scheduleAutoSave()
  }, [scheduleAutoSave])

  const saveNow = useCallback((): Promise<void> => {
    if (saveNowRef.current) return saveNowRef.current
    // Report an unseen failure before allowing an explicit retry of that draft.
    const retryable = new Map([...failuresRef.current].filter(([, failure]) => failure.reported))
    flushFailureRef.current = [...failuresRef.current.values()].find((failure) => !failure.reported)?.error ?? null

    const flush = async () => {
      while (true) {
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
        const pending = queueRef.current
        if (pending) await pending
        if (queueRef.current && queueRef.current !== pending) continue

        const filePath = activeFilePathRef.current
        const draft = filePath ? draftsRef.current.get(filePath) : undefined
        const failure = filePath ? failuresRef.current.get(filePath) : undefined
        if (filePath && draft !== undefined) {
          if (failure && (retryable.get(filePath) === failure || draft !== failure.content)) {
            retryable.delete(filePath)
            queueSave(filePath, draft, true)
            continue
          }
          if (!failure && draft !== (savedContentRef.current.get(filePath)?.content ?? '')) {
            queueSave(filePath, draft)
            continue
          }
          if (!failure) draftsRef.current.delete(filePath)
        }

        const failures = [...failuresRef.current.values()]
        failures.forEach((failure) => { failure.reported = true })
        const error = flushFailureRef.current ?? failures[0]?.error
        if (error) throw error
        return
      }
    }

    const operation = flush().finally(() => { saveNowRef.current = null })
    saveNowRef.current = operation
    return operation
  }, [queueSave])

  const retryFailedSave = useCallback(({ filePath, content, guestSource }: SaveInput) => {
    if (filePath !== activeFilePathRef.current || saveNowRef.current || queuedContentRef.current.has(filePath)) return
    const failure = failuresRef.current.get(filePath)
    const draft = draftsRef.current.get(filePath)
    if (!failure || failure.content !== content || draft === undefined) return
    if (!sameGuestSource(failure.guestSource, guestSource) || failure.guestSource?.baseContent !== guestSource?.baseContent) return

    // The banner already reported this failure. Leave other files and any new
    // failure unacknowledged for saveNow, including a concurrent compile or exit.
    failure.reported = true
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null
    queueSave(filePath, draft, true)
  }, [queueSave])

  const switchFile = useCallback((filePath: string | null) => {
    if (filePath === activeFilePathRef.current) return
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null
    const currentPath = activeFilePathRef.current
    const draft = currentPath ? draftsRef.current.get(currentPath) : undefined
    if (currentPath && draft !== undefined) queueSave(currentPath, draft)

    const nextDraft = filePath ? draftsRef.current.get(filePath) : undefined
    // Only a deliberate reopen without a draft can adopt a new row at this path.
    if (filePath && nextDraft === undefined && savedContentRef.current.get(filePath)?.guestSource) {
      savedContentRef.current.delete(filePath)
    }
    localEditsRef.current = nextDraft ?? null
    editorContentRef.current = nextDraft ?? ''
    activeFilePathRef.current = filePath
  }, [queueSave])

  const applyServerContent = useCallback((content: string, force = false, guestSource?: GuestFileSource): boolean => {
    const filePath = activeFilePathRef.current
    if (guestSource && guestSource.path !== filePath) return false
    const opened = filePath ? savedContentRef.current.get(filePath)?.guestSource : undefined
    if (opened && !sameGuestSource(opened, guestSource)) return false
    const dirty = !force && localEditsRef.current !== null
    if (filePath && (!dirty || !guestSource)) savedContentRef.current.set(filePath, { filePath, content, guestSource })
    if (dirty) return false
    if (force && filePath) {
      // 恢复版本后以服务端内容为准：清掉全部草稿与失败记录，自动保存才不会
      // 把恢复前的本地内容再写回去。
      draftsRef.current.clear()
      failuresRef.current.clear()
      setGuestConflicts([])
      localEditsRef.current = null
    }
    editorContentRef.current = content
    return true
  }, [])

  const getContent = useCallback(() => editorContentRef.current, [])

  const discardLocalEdits = useCallback(() => {
    // 连待触发的自动保存一起取消，否则它还会用旧缓冲把恢复前的内容写回去。
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null
    draftsRef.current.clear()
    failuresRef.current.clear()
    setGuestConflicts([])
    localEditsRef.current = null
  }, [])

  const setActiveFile = useCallback((filePath: string) => {
    activeFilePathRef.current = filePath
  }, [])

  return useMemo<AutoSaveHandle>(
    () => ({ onChange, saveNow, retryFailedSave, switchFile, guestConflicts, applyServerContent, discardLocalEdits, getContent, setActiveFile }),
    [onChange, saveNow, retryFailedSave, switchFile, guestConflicts, applyServerContent, discardLocalEdits, getContent, setActiveFile],
  )
}
