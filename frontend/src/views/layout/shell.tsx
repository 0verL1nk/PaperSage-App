import { DesktopDownload } from './desktop-download'
import { useSyncExternalStore, type ReactNode, type Ref } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronRight, Moon, PanelLeft, Settings, Sun } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useTheme } from '@/app/theme-context'
import { BrandMark } from '@/components/shared/brand-mark'
import { Button } from '@/components/ui/button'
import { isDesktop } from '@/lib/desktop'

function subscribeColorScheme(notify: () => void) {
  const scheme = window.matchMedia?.('(prefers-color-scheme: dark)')
  scheme?.addEventListener('change', notify)
  return () => scheme?.removeEventListener('change', notify)
}

export function ThemeSwitch({ showLabel = false }: { showLabel?: boolean }) {
  const { i18n } = useTranslation()
  const { theme, setTheme } = useTheme()
  const systemDark = useSyncExternalStore(subscribeColorScheme, () => !!window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  const dark = theme === 'system' ? systemDark : theme === 'dark'
  const Icon = dark ? Sun : Moon
  const label = i18n?.language?.startsWith('en')
    ? (dark ? 'Use light theme' : 'Use dark theme') : (dark ? '切换到浅色' : '切换到深色')
  return <Button variant="ghost" size={showLabel ? 'default' : 'icon'}
    className={showLabel ? 'min-h-[48px] justify-start gap-3 px-3 font-normal text-muted-foreground' : 'size-[44px] text-muted-foreground'} title={label}
    aria-label={label} onClick={() => setTheme(dark ? 'light' : 'dark')}>
    <Icon className={showLabel ? 'size-4' : 'size-5'} />{showLabel && label}
  </Button>
}

export function RailToggle({ expanded, onToggle, ref }: { expanded: boolean; onToggle: () => void; ref?: Ref<HTMLButtonElement> }) {
  const { i18n } = useTranslation()
  const label = i18n?.language?.startsWith('en')
    ? (expanded ? 'Collapse sidebar' : 'Expand sidebar') : (expanded ? '收起侧栏' : '展开侧栏')
  return <Button variant="ghost" size="icon" ref={ref} title={label} aria-label={label} aria-expanded={expanded}
    className="size-[44px] text-muted-foreground" onClick={onToggle}><PanelLeft className="size-5" /></Button>
}

export function ShellRail({ children, onCollapse, toggleRef, guest, settings, onNavigate }: {
  toggleRef?: Ref<HTMLButtonElement>
  children: ReactNode; onCollapse?: () => void; guest: boolean; settings?: boolean; onNavigate?: () => void
}) {
  const { t, i18n } = useTranslation()
  const en = i18n?.language?.startsWith('en')
  return <div className="flex h-full min-h-0 w-full flex-col bg-sidebar px-4 text-secondary-text">
    <div className="desktop-drag flex h-20 [@media(max-height:600px)]:h-14 shrink-0 items-center justify-between pl-2">
      <Link to="/app/projects" onClick={onNavigate} aria-label={t('nav.backToProjects')}
        className="desktop-no-drag flex min-h-[44px] items-center gap-2 rounded-lg text-xl font-bold tracking-tight text-foreground">
        <BrandMark className="size-8" />PaperSage
      </Link>
      {onCollapse && <div className="desktop-no-drag"><RailToggle ref={toggleRef} expanded onToggle={onCollapse} /></div>}
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-4 [@media(max-height:600px)]:pb-1 -mx-1">{children}</div>
    <div className="mb-3 [@media(max-height:600px)]:mb-1 flex shrink-0 flex-wrap items-center justify-between">
      <Link to="/app/settings" onClick={onNavigate} aria-current={settings ? 'page' : undefined}
        className="flex min-h-[44px] items-center gap-2 rounded-lg px-2 text-body-sm hover:bg-muted aria-current:bg-sidebar-accent aria-current:text-primary">
        <Settings className="size-[18px]" />{t('nav.settings')}
      </Link>
      <DesktopDownload />
    </div>
    {guest && <Link to="/auth" onClick={onNavigate} className="flex min-h-[76px] [@media(max-height:600px)]:min-h-[60px] items-center gap-3 border-t px-2 text-foreground hover:text-primary">
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-h3 text-primary">{en ? 'G' : '访'}</span>
      <span className="min-w-0 flex-1 text-body-sm font-medium">{en ? 'Guest workspace' : '访客工作区'}
        <span className="block text-caption text-muted-foreground">{en ? 'Saved locally' : isDesktop() ? '保存在本机' : '保存在本机浏览器'}</span>
      </span>
      <ChevronRight className="size-4" />
    </Link>}
  </div>
}

export function RailNav({ children, label }: { children: ReactNode; label: string }) {
  return <nav aria-label={label} className="rail-nav">
    {children}
  </nav>
}
