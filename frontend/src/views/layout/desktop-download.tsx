import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, ExternalLink, MonitorDown } from 'lucide-react'
import { isDesktop } from '@/lib/desktop'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'

const release = 'https://github.com/0verL1nk/PaperSage-App/releases/latest'
const installer = release + '/download/papersage-windows-amd64-installer.exe'

export function DesktopDownload({ compact = false }: { compact?: boolean }) {
  const { i18n } = useTranslation()
  const heading = useRef<HTMLHeadingElement>(null)
  if (isDesktop()) return null
  const en = i18n?.language?.startsWith('en')
  const label = en ? 'Download desktop app' : '下载桌面版'
  return <Dialog>
    <DialogTrigger asChild>
      <Button variant="ghost" title={label} aria-label={label}
        className={compact ? 'size-[44px] text-muted-foreground' : 'min-h-[44px] justify-start gap-2 px-2 text-body-sm font-normal text-muted-foreground max-lg:gap-3 max-lg:px-3'}>
        <MonitorDown className="size-[18px]" />{!compact && label}
      </Button>
    </DialogTrigger>
    <DialogContent className="gap-5 rounded-2xl p-6 sm:max-w-md sm:p-8"
      onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus() }}>
      <DialogTitle tabIndex={-1} ref={heading} className="pr-9 text-h3 outline-none">{label}</DialogTitle>
      <DialogDescription className="text-body-sm leading-6">
        {en ? 'For 64-bit Windows PCs. If the installer is unavailable, check the release page.'
          : '适用于 64 位 Windows 电脑。若无法下载安装包，请到发布页查看。'}
      </DialogDescription>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild className="min-h-[44px] max-w-full whitespace-normal">
          <a href={installer} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
            <Download />{en ? 'Download for Windows (64-bit)' : '下载 Windows 版（64 位）'}
          </a>
        </Button>
        <Button asChild variant="ghost" className="min-h-[44px]">
          <a href={release} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
            {en ? 'View release' : '查看发布页'}<ExternalLink />
          </a>
        </Button>
      </div>
    </DialogContent>
  </Dialog>
}
