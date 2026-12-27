import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'

// Monaco 0.55 queues cursor highlights without observing the promise returned
// by Delayer. Its dispose() rejects that promise. Only settle an outstanding
// draw on the departing view, leaving the timer and normal highlighting to Monaco.
export function finishPendingHighlight(contribution: unknown) {
  const delay = (contribution as {
    wordHighlighter?: { runDelayer?: {
      task?: unknown
      completionPromise?: unknown
      doResolve?: (value: null) => void
    } }
  } | null)?.wordHighlighter?.runDelayer
  if (!delay?.completionPromise || typeof delay.task !== 'function' || typeof delay.doResolve !== 'function') return
  delay.task = null
  delay.doResolve(null)
  delay.completionPromise = null
}

/** Keep just the current file's undo stack across mobile tabs. The Monaco view still unmounts. */
export function useWritingEditorSession(
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  mountVersion: number,
  identity: string | null,
  visible: boolean,
  content: string,
) {
  const model = useRef<editor.ITextModel | null>(null)
  const view = useRef<editor.ICodeEditorViewState | null>(null)

  useLayoutEffect(() => {
    const instance = editorRef.current
    if (!visible || !instance) return
    return () => {
      view.current = instance.saveViewState()
      finishPendingHighlight(instance.getContribution('editor.contrib.wordHighlighter'))
    }
  }, [visible, identity, editorRef, mountVersion])
  useEffect(() => () => {
    model.current?.dispose()
    model.current = null
    view.current = null
  }, [identity])

  return {
    props: {
      path: identity ? `inmemory://writing/${encodeURIComponent(identity)}` : undefined,
      keepCurrentModel: !!identity,
      saveViewState: false,
      beforeMount: () => {
        if (model.current && model.current.getValue() !== content) {
          model.current.dispose()
          model.current = null
          view.current = null
        }
      },
    },
    attach(instance: editor.IStandaloneCodeEditor) {
      model.current = instance.getModel()
      if (view.current) {
        // Monaco schedules word highlights from the restored cursor. Replaying
        // the old view's transient highlight as well cancels that pending task.
        const { contributionsState } = view.current
        instance.restoreViewState({
          ...view.current,
          contributionsState: { ...contributionsState, 'editor.contrib.wordHighlighter': false },
        })
        instance.focus()
      }
    },
  }
}
