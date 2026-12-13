import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearch } from '@tanstack/react-router'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { LoadingState, PageContainer, PageHeader } from '@/components/shared'
import { useSettingsStore } from '@/store/settings-store'
import { GeneralSettings } from './GeneralSettings'
import { EditorSettings } from './EditorSettings'
import { AgentSettings } from './AgentSettings'
import { AccountSettings } from './AccountSettings'
import { AboutSettings } from './AboutSettings'
import { AiUsageSettings } from './AiUsageSettings'

const TAB_VALUES = ['ui', 'editor', 'agent', 'aiUsage', 'account', 'about'] as const

export function SettingsPage() {
  const { t } = useTranslation()
  const { settings, fetchSettings, loading } = useSettingsStore()
  const search = useSearch({ strict: false }) as { tab?: string }
  const initialTab = TAB_VALUES.find((tab) => tab === search.tab) ?? 'ui'
  // 窄屏页签行可横滑：右缘渐变提示「右侧还有页签」，滑到底自动消失。
  // 首帧设置还在加载时页签行尚未挂载，用回调 ref 拿元素，挂上后再挂监听。
  const [tabListEl, setTabListEl] = useState<HTMLDivElement | null>(null)
  const [showScrollHint, setShowScrollHint] = useState(false)

  const syncScrollHint = useCallback(() => {
    if (!tabListEl) return
    setShowScrollHint(tabListEl.scrollWidth - tabListEl.clientWidth - tabListEl.scrollLeft > 1)
  }, [tabListEl])

  useEffect(() => {
    if (!tabListEl) return
    // 窗口 resize 会改变页签行宽度，但不触发 scroll，必须显式重算。
    // 首帧由 ResizeObserver 的回调补上（observe 时会立即回调一次），
    // 不在 effect 里同步 setState，避免级联渲染。
    window.addEventListener('resize', syncScrollHint)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncScrollHint)
    observer?.observe(tabListEl)
    return () => {
      window.removeEventListener('resize', syncScrollHint)
      observer?.disconnect()
    }
  }, [tabListEl, syncScrollHint])

  useEffect(() => {
    if (!settings) {
      fetchSettings().catch(() => {})
    }
  }, [settings, fetchSettings])

  if (loading && !settings) {
    return (
      <PageContainer size="narrow">
        <LoadingState title={t('common.loadingSettings')} variant="spinner" compact />
      </PageContainer>
    )
  }

  return (
    <PageContainer size="narrow" className="space-y-6">
      <PageHeader title={t('settings.pageTitle')} />
      <Tabs defaultValue={initialTab} className="w-full">
        {/* 窄屏 6 个页签改为单行横滑，触控高度 ≥44px；min-h 覆盖 TabsList 基础 h-8。 */}
        <div className="relative mb-4">
          <TabsList
            ref={setTabListEl}
            onScroll={syncScrollHint}
            className="min-h-[50px] w-full flex-nowrap justify-start overflow-x-auto sm:min-h-8 sm:w-fit"
          >
            <TabsTrigger value="ui" className="min-h-[44px] flex-none sm:min-h-0">{t('settings.tabGeneral')}</TabsTrigger>
            <TabsTrigger value="editor" className="min-h-[44px] flex-none sm:min-h-0">{t('settings.tabEditor')}</TabsTrigger>
            <TabsTrigger value="agent" className="min-h-[44px] flex-none sm:min-h-0">{t('settings.tabAgent')}</TabsTrigger>
            <TabsTrigger value="aiUsage" className="min-h-[44px] flex-none sm:min-h-0">{t('settings.tabAiUsage')}</TabsTrigger>
            <TabsTrigger value="account" className="min-h-[44px] flex-none sm:min-h-0">{t('settings.tabAccount')}</TabsTrigger>
            <TabsTrigger value="about" className="min-h-[44px] flex-none sm:min-h-0">{t('settings.tabAbout')}</TabsTrigger>
          </TabsList>
          <span
            aria-hidden
            data-testid="tab-scroll-hint"
            className={`pointer-events-none absolute inset-y-0 right-0 w-10 rounded-r-lg bg-gradient-to-l from-muted to-transparent ${showScrollHint ? 'opacity-100' : 'opacity-0'}`}
          />
        </div>
        <TabsContent value="ui">
          <GeneralSettings />
        </TabsContent>
        <TabsContent value="editor">
          <EditorSettings />
        </TabsContent>
        <TabsContent value="agent">
          <AgentSettings />
        </TabsContent>
        <TabsContent value="aiUsage">
          <AiUsageSettings />
        </TabsContent>
        <TabsContent value="account">
          <AccountSettings />
        </TabsContent>
        <TabsContent value="about">
          <AboutSettings />
        </TabsContent>
      </Tabs>
    </PageContainer>
  )
}
