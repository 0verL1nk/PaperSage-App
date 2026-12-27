import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GroupImperativeHandle, Layout } from 'react-resizable-panels'
import type { WritingPane } from './writing-pane-bar'

type Tool = Exclude<WritingPane, 'editor'>
type Left = 'files' | 'ai'

const minimum = { files: 208, ai: 300, comments: 280, preview: 292 }
const preferred = { files: 236, ai: 344, comments: 320, preview: 388 }
const editorMinimum = 400
const separator = 4

/** Group layouts use percentages. Panel constraints and the measured workspace use CSS pixels. */
export function writingLayout(width: number, tool: Tool | null, pinned: Left | null, sizes: Layout) {
  const right = tool === 'comments' || tool === 'preview' ? tool : null
  const left = tool === 'files' || tool === 'ai' ? tool
    : pinned && (!right || width >= minimum[pinned] + minimum[right] + 480 + 2 * separator)
      ? pinned : null
  const space = Math.max(1, width - (Number(!!left) + Number(!!right)) * separator)
  const percent = (px: number) => px * 100 / space
  function size(name: Tool, reserve: number) {
    const saved = sizes[name] ?? (name === 'files' || name === 'ai' ? sizes.sidebar : undefined)
    const target = Number.isFinite(saved) && saved > 0 && saved < 100
      ? Math.max(saved, name === 'ai' && !sizes.ai ? percent(preferred.ai) : 0)
      : percent(preferred[name])
    return Math.max(percent(minimum[name]), Math.min(target, 100 - percent(editorMinimum + reserve)))
  }
  const layout: Layout = {}
  if (left) layout.sidebar = size(left, right ? minimum[right] : 0)
  // v4 validates setLayout values against constraints in DOM order.
  layout.editor = 100
  if (right) layout[right] = size(right, (layout.sidebar ?? 0) * space / 100)
  layout.editor = 100 - (layout.sidebar ?? 0) - (right ? layout[right] : 0)
  return { left, right, layout, leftMin: left && minimum[left], rightMin: right && minimum[right] }
}

function loadSizes(key: string): Layout {
  try {
    const raw = localStorage.getItem(key)
    const value = raw && JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* Storage may be unavailable in private browsing. */ }
  return {}
}

export function useWritingLayout(mobile: boolean, wide: boolean, initialPreview: boolean) {
  const group = useRef<GroupImperativeHandle>(null)
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(1100)
  const key = wide ? 'papersage.writing-panels-v2' : 'papersage.writing-panels'
  // Keep the original three/four-column layouts intact for rollback. Only a user resize writes a preference.
  const [overrides, setOverrides] = useState<Record<string, Layout>>({})
  const sizes = useMemo(() => ({
    ...loadSizes(key), ...(overrides[key] ?? loadSizes(key + '-tools')),
  }), [key, overrides])
  const [tool, setTool] = useState<Tool | null>(() => {
    if (initialPreview) return 'preview'
    if (sizes.sidebar === 0 && !sizes.files && !sizes.ai) return null
    try {
      return localStorage.getItem('papersage.writing-tab') === 'ai' ? 'ai' : 'files'
    } catch { return 'files' }
  })
  const [pinned, setPinned] = useState<Left | null>(null)
  useLayoutEffect(() => {
    const element = container.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const measure = () => { if (element.clientWidth) setWidth(element.clientWidth) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const split = useMemo(() => writingLayout(width, tool, pinned, sizes), [width, tool, pinned, sizes])
  const { left, right, layout } = split
  useLayoutEffect(() => {
    if (mobile) return
    // Conditional panels register in a child layout effect. Applying the new ids to
    // the previous group can leave a just-opened tool with flex-grow: 1.
    const frame = requestAnimationFrame(() => group.current?.setLayout(layout))
    return () => cancelAnimationFrame(frame)
  }, [layout, mobile])

  const open = useCallback((next: Tool | null) => {
    if (next === 'files' || next === 'ai') {
      setPinned((current) => current && next)
      try { localStorage.setItem('papersage.writing-tab', next) } catch { /* Session only. */ }
    }
    setTool(next)
  }, [])

  const toggle = (next: Tool) => {
    if (left === next) {
      setPinned(null)
      setTool(right)
    } else if (right === next) {
      setTool(pinned)
    } else open(next)
  }
  const togglePin = () => {
    if (pinned && !right) setTool(pinned)
    setPinned(pinned ? null : left)
  }

  const resizing = useRef(false)
  function remember(next: Layout) {
    if (!resizing.current || mobile || !next.editor) return
    resizing.current = false
    const resized = { ...sizes }
    if (left && next.sidebar) resized[left] = next.sidebar
    if (right && next[right]) resized[right] = next[right]
    setOverrides((previous) => ({ ...previous, [key]: resized }))
    try {
      localStorage.setItem(key + '-tools', JSON.stringify(resized))
    } catch { /* Resizing still works without persistent storage. */ }
  }
  return {
    ...split, container, group, pinned, open, toggle, togglePin, remember,
    beginResize: () => { resizing.current = true },
  }
}
