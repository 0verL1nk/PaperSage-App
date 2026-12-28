import { sha256 } from 'js-sha256'
import type { editor } from 'monaco-editor'
import type { GuestFileSource } from '@/services/guest-local-workspace'

export interface GuestWritingPlace {
  path: string
  fileId: string
  offset: number
  digest: string
}

const key = (projectId: string) => `papersage:guest:writing-place:v1:${projectId}`

// Bind the exact UTF-16 insertion point to the whole revision, including line endings.
// Never store the text or search for a matching sentence in a changed manuscript.
function digest({ projectId, path, fileId }: GuestFileSource, text: string, offset: number) {
  return sha256(JSON.stringify([projectId, path, fileId, offset, text]))
}

/** undefined = first visit, null = cannot safely reopen. */
export function loadPlace(projectId: string): GuestWritingPlace | null | undefined {
  try {
    const raw = localStorage.getItem(key(projectId))
    if (raw === null) return undefined
    const place = JSON.parse(raw)
    if (typeof place?.path !== 'string' || !place.path || typeof place.fileId !== 'string' || !place.fileId
      || !Number.isSafeInteger(place.offset) || typeof place.digest !== 'string') return null
    return place
  } catch {
    return null
  }
}

export function matchesPlace(place: GuestWritingPlace, source: GuestFileSource): boolean {
  const { baseContent: text } = source
  const { offset } = place
  if (place.fileId !== source.fileId || place.path !== source.path
    || !Number.isSafeInteger(offset) || offset < 0 || offset > text.length) return false
  if (text[offset - 1] === '\r' && text[offset] === '\n') return false
  if ((text.codePointAt(offset - 1) ?? 0) > 0xffff) return false
  return place.digest === digest(source, text, offset)
}

export function savePlace(source: GuestFileSource, text: string, offset: number) {
  const { projectId, fileId, path } = source
  try {
    localStorage.setItem(key(projectId), JSON.stringify({ fileId, path, offset, digest: digest(source, text, offset) }))
  } catch {
    // A full store can still replace an older, longer record with a marker.
    // Do not silently steer the next visit back to the previous manuscript.
    try {
      localStorage.setItem(key(projectId), 'null')
    } catch {
      // Unavailable storage must not interrupt editing or the normal save.
    }
  }
}

/** Observe only this mounted editor. A placeholder or restored view alone is not an edit. */
export function trackGuestPlace(instance: editor.IStandaloneCodeEditor, source: GuestFileSource, selected: boolean) {
  const model = instance.getModel()
  if (!model) return
  let timer: number | undefined
  let pending: { text: string; offset: number } | undefined
  const flush = () => {
    window.clearTimeout(timer)
    if (!pending) return
    savePlace(source, pending.text, pending.offset)
    pending = undefined
  }
  const capture = () => {
    const position = instance.getPosition()
    if (!position || instance.getModel() !== model || model.isDisposed()) return
    pending = { text: model.getValue(), offset: model.getOffsetAt(position) }
    window.clearTimeout(timer)
    timer = window.setTimeout(flush, 300)
  }
  if (selected) capture()
  const cursor = instance.onDidChangeCursorPosition(() => {
    if (instance.hasTextFocus()) capture()
  })
  const edit = instance.onDidChangeModelContent(() => {
    if (instance.hasTextFocus()) capture()
  })
  const blur = instance.onDidBlurEditorText(flush)
  window.addEventListener('pagehide', flush)
  instance.onDidDispose(() => {
    flush()
    window.removeEventListener('pagehide', flush)
    blur.dispose()
    cursor.dispose()
    edit.dispose()
  })
}
