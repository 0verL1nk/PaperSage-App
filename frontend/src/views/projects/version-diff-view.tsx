import { DiffEditor, useMonaco } from '@monaco-editor/react'
import type { editor } from 'monaco-editor'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileImage, FileWarning } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ErrorState, LoadingState, StateBlock } from '@/components/shared'
import { downloadBlob } from '@/services/client'
import { useTheme } from '@/app/theme-context'
import type { FileChange, VersionDiffResponse } from '@/services/version-api'

interface VersionDiffViewProps {
  file: FileChange
  diff: VersionDiffResponse | undefined
  isLoading: boolean
  isError: boolean
  onRetry: () => void
  /** 只把这个文件恢复为版本内容；不传则不显示入口。 */
  onRestoreFile?: () => void
}

type MonacoThemeApi = {
  editor: {
    defineTheme: (name: string, theme: editor.IStandaloneThemeData) => void
  }
}

const DIFF_THEME = 'papersage-diff'
const DIFF_THEME_DARK = 'papersage-diff-dark'
const NARROW_QUERY = '(max-width: 1023px)'

// 只改差异背景，文字颜色沿用基础主题；hex 透明叠加避免覆盖语法高亮。
function defineDiffThemes(monaco: MonacoThemeApi) {
  monaco.editor.defineTheme(DIFF_THEME, {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: {
      'diffEditor.insertedLineBackground': '#2da44e14',
      'diffEditor.removedLineBackground': '#cf222e14',
      'diffEditor.insertedTextBackground': '#2da44e26',
      'diffEditor.removedTextBackground': '#cf222e26',
      'diffEditor.diagonalFill': '#00000010',
    },
  })
  monaco.editor.defineTheme(DIFF_THEME_DARK, {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'diffEditor.insertedLineBackground': '#2ea04326',
      'diffEditor.removedLineBackground': '#f8514926',
      'diffEditor.insertedTextBackground': '#2ea04333',
      'diffEditor.removedTextBackground': '#f8514933',
      'diffEditor.diagonalFill': '#ffffff12',
    },
  })
}

function useNarrowLayout() {
  const [narrow, setNarrow] = useState(() => {
    if (typeof window === 'undefined') return false
    if (typeof window.matchMedia !== 'function') return window.innerWidth < 1024
    return window.matchMedia(NARROW_QUERY).matches
  })

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      const onResize = () => setNarrow(window.innerWidth < 1024)
      window.addEventListener('resize', onResize)
      return () => window.removeEventListener('resize', onResize)
    }
    const query = window.matchMedia(NARROW_QUERY)
    const onChange = () => setNarrow(query.matches)
    onChange()
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  return narrow
}

function languageForPath(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (['tex', 'cls', 'sty', 'bst', 'def', 'lof', 'lot', 'toc'].includes(ext)) return 'latex'
  if (ext === 'bib') return 'bibtex'
  if (ext === 'md') return 'markdown'
  return 'plaintext'
}

export function VersionDiffView({
  file,
  diff,
  isLoading,
  isError,
  onRetry,
  onRestoreFile,
}: VersionDiffViewProps) {
  const { t } = useTranslation()
  const narrow = useNarrowLayout()
  const { theme } = useTheme()
  const monaco = useMonaco()

  useEffect(() => {
    if (monaco) defineDiffThemes(monaco)
  }, [monaco])

  const dark = theme === 'dark'
    || (theme === 'system' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-color-scheme: dark)').matches)

  const download = async (url: string | null) => {
    if (!url) return
    try {
      const blob = await downloadBlob(url)
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = file.file_path.split('/').pop() || 'file'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(objectUrl)
    } catch {
      toast.error(t('versions.downloadFailed'))
    }
  }

  if (file.status === 'unchanged') {
    return (
      <StateBlock
        compact
        className="h-full"
        title={t('versions.identical')}
      />
    )
  }

  if (isLoading) {
    return (
      <LoadingState
        compact
        className="h-full p-6"
        title={t('versions.loadingDiff')}
        rows={6}
      />
    )
  }

  if (isError || !diff) {
    return (
      <ErrorState
        compact
        className="h-full"
        title={t('versions.diffLoadFailed')}
        onRetry={onRetry}
      />
    )
  }

  const downloadActions = (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={!diff.old_download_url}
        onClick={() => void download(diff.old_download_url)}
      >
        {t('versions.downloadThis')}
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={!diff.new_download_url}
        onClick={() => void download(diff.new_download_url)}
      >
        {t('versions.downloadCurrent')}
      </Button>
    </div>
  )

  if (diff.is_binary) {
    return (
      <StateBlock
        compact
        className="h-full"
        icon={FileImage}
        title={t('versions.binaryNotice')}
        action={downloadActions}
      />
    )
  }

  if (diff.too_large) {
    return (
      <StateBlock
        compact
        className="h-full"
        icon={FileWarning}
        title={t('versions.tooLarge')}
        action={downloadActions}
      />
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {onRestoreFile && (
        <div className="flex flex-none items-center justify-end gap-2 border-b border-border px-3 py-1.5">
          <Button variant="outline" size="sm" className="h-8" onClick={onRestoreFile}>
            {t('versions.restoreFileAction')}
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1" data-testid="version-diff-view">
        <DiffEditor
          height="100%"
          language={languageForPath(file.file_path)}
          original={diff.old_text}
          modified={diff.new_text}
          theme={dark ? DIFF_THEME_DARK : DIFF_THEME}
          options={{
            ariaLabel: '稿件版本对比',
            readOnly: true,
            originalEditable: false,
            minimap: { enabled: false },
            renderSideBySide: !narrow,
            automaticLayout: true,
            scrollBeyondLastLine: false,
            renderOverviewRuler: false,
            folding: false,
            fontSize: 13,
            lineHeight: 1.6,
            wordWrap: 'on',
          }}
        />
      </div>
    </div>
  )
}
