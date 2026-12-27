import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'
import { RadioGroup } from 'radix-ui'
import { useSettingsStore } from '@/store/settings-store'
import type { Theme } from '@/app/theme-context'
import { toast } from 'sonner'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'

const THEME_OPTIONS: Array<{ value: Theme; labelKey: string }> = [
  { value: 'light', labelKey: 'settings.themeLight' },
  { value: 'dark', labelKey: 'settings.themeDark' },
  { value: 'system', labelKey: 'settings.themeSystem' },
]

/** 在预览内部应用目标主题的同一组颜色，不随当前页面反转。 */
function ThemePreview({ kind }: { kind: Theme }) {
  return (
    <span aria-hidden="true" data-appearance={kind === 'dark' ? 'dark' : 'light'}
      className="relative flex h-[58px] w-full overflow-hidden rounded-lg border border-border bg-muted sm:h-[104px]">
      {kind === 'system' && (
        <span data-appearance="dark" className="absolute inset-y-0 right-0 w-[55%] bg-muted [clip-path:polygon(38%_0,100%_0,100%_100%,0_100%)]" />
      )}
      <span className="relative m-[7%] flex w-full gap-[6%] overflow-hidden rounded-sm bg-background p-[6%] shadow-sm">
        <span className="flex w-[24%] flex-col gap-[12%] rounded-sm bg-accent p-[8%]">
          <span className="h-[10%] min-h-[2px] rounded-full bg-primary/30" />
          <span className="h-[10%] min-h-[2px] w-4/5 rounded-full bg-primary/30" />
          <span className="h-[10%] min-h-[2px] rounded-full bg-primary/30" />
        </span>
        <span className="flex flex-1 flex-col gap-[12%] pt-[2%]">
          <span className="h-[10%] min-h-[2px] rounded-full bg-muted-foreground/40" />
          <span className="h-[10%] min-h-[2px] w-3/4 rounded-full bg-border" />
          <span className="h-[10%] min-h-[2px] w-11/12 rounded-full bg-border" />
        </span>
      </span>
    </span>
  )
}

export function GeneralSettings() {
  const { settings, patchCategory } = useSettingsStore()
  const { t } = useTranslation()
  const ui = settings?.ui

  if (!ui) return null

  function handleChange(key: string, value: unknown) {
    patchCategory('ui', { [key]: value }).catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) toast.error(t('settings.saveFailed'))
    })
  }

  function handleThemeChange(value: Theme) {
    handleChange('theme', value)
  }

  function handleLanguageChange(value: string) {
    handleChange('language', value)
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="max-sm:sr-only">
          <CardTitle>{t('settings.appearanceTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 sm:space-y-6">
          <section className="space-y-3">
            <h3 className="text-body-sm font-semibold text-foreground">{t('settings.theme')}</h3>
            <RadioGroup.Root
              aria-label={t('settings.theme')}
              value={ui.theme}
              onValueChange={(value) => handleThemeChange(value as Theme)}
              className="grid grid-cols-3 gap-2.5 sm:gap-4"
            >
              {THEME_OPTIONS.map((option) => {
                const selected = ui.theme === option.value
                return (
                  <RadioGroup.Item
                    key={option.value}
                    value={option.value}
                    data-testid={`theme-option-${option.value}`}
                    className="group flex cursor-pointer flex-col items-center gap-2 rounded-xl outline-none"
                  >
                    <span
                      className={`w-full rounded-xl border-2 p-1 transition-colors group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background ${
                        selected ? 'border-primary bg-primary/5' : 'border-transparent hover:border-border'
                      }`}
                    >
                      <ThemePreview kind={option.value} />
                    </span>
                    <span className={`flex items-center gap-1 text-caption ${selected ? 'font-medium text-foreground' : 'text-muted-foreground'}`}>
                      {selected && <Check aria-hidden className="size-3.5" />}
                      {t(option.labelKey)}
                    </span>
                  </RadioGroup.Item>
                )
              })}
            </RadioGroup.Root>
          </section>

          <div className="flex items-center justify-between border-t border-border/60 pt-4">
            <Label htmlFor="language">{t('settings.language')}</Label>
            <Select
              value={ui.language}
              onValueChange={handleLanguageChange}
            >
              <SelectTrigger id="language" className="min-h-[44px] w-44 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem className="min-h-[44px]" value="zh-CN">{t('settings.langZh')}</SelectItem>
                <SelectItem className="min-h-[44px]" value="en-US">{t('settings.langEn')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Leave room for the error notification above the mobile navigation. */}
      <Card className="max-sm:flex-row max-sm:items-center max-sm:justify-between max-sm:gap-2 max-sm:py-1">
        <CardHeader className="max-sm:min-w-28 max-sm:pr-0">
          <CardTitle>{t('settings.navigationTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="max-sm:pl-0">
          <div className="flex items-center gap-3">
            <Checkbox
              id="sidebar-collapsed"
              className="after:-inset-4"
              checked={ui.sidebar_collapsed}
              onCheckedChange={(v) => handleChange('sidebar_collapsed', !!v)}
            />
            <Label htmlFor="sidebar-collapsed" className="min-h-[44px] cursor-pointer leading-snug">{t('settings.collapseSidebar')}</Label>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
