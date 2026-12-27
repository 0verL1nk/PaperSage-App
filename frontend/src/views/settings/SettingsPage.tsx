import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearch } from '@tanstack/react-router'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { LoadingState, PageContainer, PageHeader } from '@/components/shared'
import { useOverflowHint } from '@/hooks/use-overflow-hint'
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
  const { hasOverflow: showScrollHint, syncHint: syncScrollHint } = useOverflowHint(tabListEl)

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
    <PageContainer size="narrow" className="space-y-4">
      <PageHeader title={t('settings.pageTitle')} />
      <Tabs defaultValue={initialTab} className="w-full">
        {/* 窄屏 6 个页签改为单行横滑，触控高度 ≥44px；min-h 覆盖 TabsList 基础 h-8。 */}
        <div className="relative mb-2">
          <TabsList
            ref={setTabListEl}
            onScroll={syncScrollHint}
            className="min-h-[50px] w-full flex-nowrap justify-start overflow-x-auto sm:w-fit"
          >
            <TabsTrigger value="ui" className="min-h-[44px] min-w-[44px] flex-none px-2 sm:px-3">{t('settings.tabGeneral')}</TabsTrigger>
            <TabsTrigger value="editor" className="min-h-[44px] min-w-[44px] flex-none px-2 sm:px-3">{t('settings.tabEditor')}</TabsTrigger>
            <TabsTrigger value="agent" className="min-h-[44px] min-w-[44px] flex-none px-2 sm:px-3">{t('settings.tabAgent')}</TabsTrigger>
            <TabsTrigger value="aiUsage" className="min-h-[44px] min-w-[44px] flex-none px-2 sm:px-3">{t('settings.tabAiUsage')}</TabsTrigger>
            <TabsTrigger value="account" className="min-h-[44px] min-w-[44px] flex-none px-2 sm:px-3">{t('settings.tabAccount')}</TabsTrigger>
            <TabsTrigger value="about" className="min-h-[44px] min-w-[44px] flex-none px-2 sm:px-3">{t('settings.tabAbout')}</TabsTrigger>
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
