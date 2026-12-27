import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSessionStore } from '@/store'
import { readGuestSidebarPreference, useSettingsStore } from '@/store/settings-store'

/** A compact drawer is temporary. Only a manual desktop toggle overrides the
 * preference for this layout, including when settings arrive after the click. */
export function useRailState(compact: boolean) {
  const guest = useSessionStore(state => state.isGuest)
  const preferred = useSettingsStore(state => state.settings?.ui?.sidebar_collapsed)
  const [guestDefault] = useState(() => guest && readGuestSidebarPreference())
  const [manual, setManual] = useState<boolean>()
  const collapsed = manual ?? (preferred ?? (guest && guestDefault))
  const toggleRef = useRef<HTMLButtonElement>(null)
  const moveFocus = useRef(false)

  useEffect(() => {
    if (compact || guest) return
    const store = useSettingsStore.getState()
    if (!store.settings && !store.loading) void store.fetchSettings().catch(() => {})
  }, [compact, guest])

  useLayoutEffect(() => {
    if (moveFocus.current) {
      moveFocus.current = false
      toggleRef.current?.focus({ preventScroll: true })
    }
  }, [collapsed])

  function toggleRail() {
    moveFocus.current = true
    setManual(!collapsed)
  }

  return { collapsed, toggleRail, toggleRef }
}
