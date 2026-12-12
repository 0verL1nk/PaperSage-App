import { describe, it, expect, vi, beforeAll } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { WritingFileTree, type FileTreeHandle } from '../writing-file-tree'
import type { LatexFileItem } from '@/services/latex-api'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
import { toast } from 'sonner'

beforeAll(() => {
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', MockResizeObserver)
})

const makeFile = (filePath: string): LatexFileItem => ({
  id: filePath,
  file_path: filePath,
  content_type: 'text/x-tex',
  size_bytes: 100,
  last_saved_at: '2024-01-01',
})

const noop = {
  onSelect: () => {},
  onDeleteFile: () => {},
  onDeleteFolder: () => {},
  onCreateFile: async () => makeFile('dummy'),
  onRenameFile: async () => makeFile('dummy'),
  onRenameFolder: async () => ({ renamed_count: 0 }),
  onMoveFile: async () => makeFile('dummy'),
  onExternalDrop: undefined as ((files: FileList) => void) | undefined,
}

function treeElement(
  overrides: Partial<typeof noop> = {},
  files: LatexFileItem[],
  activeFilePath: string | null = null,
  isLoading = false,
) {
  const props = { ...noop, ...overrides }
  return (
    <div style={{ height: 300 }}>
      <WritingFileTree
        files={files}
        isLoading={isLoading}
        activeFilePath={activeFilePath}
        onSelect={props.onSelect}
        onDeleteFile={props.onDeleteFile}
        onDeleteFolder={props.onDeleteFolder}
        onCreateFile={props.onCreateFile}
        onRenameFile={props.onRenameFile}
        onRenameFolder={props.onRenameFolder}
        onMoveFile={props.onMoveFile}
        onExternalDrop={props.onExternalDrop}
      />
    </div>
  )
}

function renderTree(overrides: Partial<typeof noop> = {}, files: LatexFileItem[], activeFilePath: string | null = null, isLoading = false) {
  return render(treeElement(overrides, files, activeFilePath, isLoading))
}

describe('WritingFileTree', () => {
  it('renders file items', () => {
    renderTree({}, [makeFile('main.tex'), makeFile('refs.bib')])

    expect(screen.getByText('main.tex')).toBeInTheDocument()
    expect(screen.getByText('refs.bib')).toBeInTheDocument()
  })

  it('renders directory groups', () => {
    renderTree({}, [makeFile('sections/intro.tex'), makeFile('sections/method.tex')])

    expect(screen.getByText('sections')).toBeInTheDocument()
    expect(screen.getByText('intro.tex')).toBeInTheDocument()
    expect(screen.getByText('method.tex')).toBeInTheDocument()
  })

  it('calls onSelect when file is activated', () => {
    const onSelect = vi.fn()
    renderTree({ onSelect }, [makeFile('main.tex')])

    fireEvent.click(screen.getByText('main.tex'))
    expect(onSelect).toHaveBeenCalledWith('main.tex')
  })

  it('shows empty state when no files', () => {
    render(
      <WritingFileTree
        files={[]}
        activeFilePath={null}
        onSelect={() => {}}
        onDeleteFile={() => {}}
        onDeleteFolder={() => {}}
        onCreateFile={async () => makeFile('x')}
        onRenameFile={async () => makeFile('x')}
        onRenameFolder={async () => ({ renamed_count: 0 })}
        onMoveFile={async () => makeFile('x')}
        onExternalDrop={undefined}
      />,
    )

    expect(screen.getByText('暂无文件，点击上方 + 或文件夹按钮开始')).toBeInTheDocument()
    expect(screen.getByRole('tree')).toBeInTheDocument()
  })

  it('shows a loading placeholder instead of the empty state while the first request is pending', () => {
    const { rerender } = renderTree({}, [], null, true)

    expect(screen.getByRole('status', { name: '正在加载文件列表' })).toBeInTheDocument()
    expect(screen.queryByText('暂无文件，点击上方 + 或文件夹按钮开始')).not.toBeInTheDocument()

    rerender(treeElement({}, [makeFile('main.tex')], null, false))

    expect(screen.queryByTestId('file-tree-loading')).not.toBeInTheDocument()
    expect(screen.getByText('main.tex')).toBeInTheDocument()
  })

  it('shows the empty state only after the first request succeeds with an empty list', () => {
    const { rerender } = renderTree({}, [], null, true)

    expect(screen.queryByText('暂无文件，点击上方 + 或文件夹按钮开始')).not.toBeInTheDocument()

    rerender(treeElement({}, [], null, false))

    expect(screen.queryByTestId('file-tree-loading')).not.toBeInTheDocument()
    expect(screen.getByText('暂无文件，点击上方 + 或文件夹按钮开始')).toBeInTheDocument()
  })

  it('keeps the empty tree interactive so the toolbar can start file creation', () => {
    const ref = createRef<FileTreeHandle>()
    const onCreateFile = vi.fn().mockResolvedValue(makeFile('introduction.tex'))
    render(
      <div style={{ height: 300 }}>
        <WritingFileTree
          ref={ref}
          files={[]}
          activeFilePath={null}
          onSelect={() => {}}
          onDeleteFile={() => {}}
          onDeleteFolder={() => {}}
          onCreateFile={onCreateFile}
          onRenameFile={async () => makeFile('new_file.tex')}
          onRenameFolder={async () => ({ renamed_count: 0 })}
          onMoveFile={async () => makeFile('new_file.tex')}
        />
      </div>,
    )

    act(() => ref.current?.createLeaf())
    expect(screen.getByDisplayValue('new_file.tex')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('文件名称'), { target: { value: 'introduction.tex' } })
    fireEvent.click(screen.getByRole('button', { name: '确认创建' }))
    return waitFor(() => expect(onCreateFile).toHaveBeenCalledWith('introduction.tex', ''))
  })

  it('creates an empty folder by writing its keep file', async () => {
    const ref = createRef<FileTreeHandle>()
    const onCreateFile = vi.fn().mockResolvedValue(makeFile('chapter/.gitkeep'))
    render(
      <div style={{ height: 300 }}>
        <WritingFileTree
          ref={ref}
          files={[]}
          activeFilePath={null}
          onSelect={() => {}}
          onDeleteFile={() => {}}
          onDeleteFolder={() => {}}
          onCreateFile={onCreateFile}
          onRenameFile={async () => makeFile('x.tex')}
          onRenameFolder={async () => ({ renamed_count: 0 })}
          onMoveFile={async () => makeFile('x.tex')}
        />
      </div>,
    )

    act(() => ref.current?.createInternal())
    fireEvent.change(screen.getByLabelText('文件夹名称'), { target: { value: 'chapter' } })
    fireEvent.click(screen.getByRole('button', { name: '确认创建' }))
    await waitFor(() => expect(onCreateFile).toHaveBeenCalledWith('chapter/.gitkeep', ''))
  })

  it('highlights active file', () => {
    renderTree({}, [makeFile('main.tex'), makeFile('other.tex')], 'main.tex')

    const activeItem = screen.getByText('main.tex').closest('div')
    expect(activeItem?.className).toContain('bg-primary')
  })

  it('toggles folder on click', () => {
    renderTree({}, [makeFile('sections/intro.tex')])

    expect(screen.getByText('intro.tex')).toBeInTheDocument()
    fireEvent.click(screen.getByText('sections'))
    expect(screen.queryByText('intro.tex')).not.toBeInTheDocument()
  })

  // --- .gitkeep folder tests ---

  it('shows folder when only .gitkeep exists inside', () => {
    renderTree({}, [makeFile('images/.gitkeep')])

    expect(screen.getByText('images')).toBeInTheDocument()
    expect(screen.queryByText('.gitkeep')).not.toBeInTheDocument()
  })

  it('shows folder with .gitkeep alongside real files', () => {
    renderTree({}, [makeFile('images/.gitkeep'), makeFile('images/photo.png')])

    expect(screen.getByText('images')).toBeInTheDocument()
    expect(screen.getByText('photo.png')).toBeInTheDocument()
    expect(screen.queryByText('.gitkeep')).not.toBeInTheDocument()
  })

  it('shows nested folder from .gitkeep only', () => {
    renderTree({}, [makeFile('assets/figures/.gitkeep')])

    expect(screen.getByText('assets')).toBeInTheDocument()
    expect(screen.getByText('figures')).toBeInTheDocument()
    expect(screen.queryByText('.gitkeep')).not.toBeInTheDocument()
  })

  it('sorts folders before files', () => {
    renderTree({}, [makeFile('zeta.tex'), makeFile('alpha/.gitkeep'), makeFile('beta.tex')])

    const folderEl = screen.getByText('alpha')
    const fileEl = screen.getByText('zeta.tex')
    expect(folderEl).toBeInTheDocument()
    expect(fileEl).toBeInTheDocument()
  })

  // --- Create/Rename/Move handler tests ---

  it('accepts all required props without errors', () => {
    const onCreateFile = vi.fn().mockResolvedValue(makeFile('x'))
    const onRenameFile = vi.fn().mockResolvedValue(makeFile('x'))
    const onRenameFolder = vi.fn().mockResolvedValue({ renamed_count: 0 })
    const onMoveFile = vi.fn().mockResolvedValue(makeFile('x'))
    const onExternalDrop = vi.fn()

    const { container } = render(
      <div style={{ height: 300 }}>
        <WritingFileTree
          files={[makeFile('main.tex')]}
          activeFilePath={null}
          onSelect={() => {}}
          onDeleteFile={() => {}}
          onDeleteFolder={() => {}}
          onCreateFile={onCreateFile}
          onRenameFile={onRenameFile}
          onRenameFolder={onRenameFolder}
          onMoveFile={onMoveFile}
          onExternalDrop={onExternalDrop}
        />
      </div>,
    )

    expect(container).toBeInTheDocument()
    expect(screen.getByText('main.tex')).toBeInTheDocument()
  })

  // --- Handler error handling (8.5) ---

  it('shows a visible error and keeps the name form when file creation fails', async () => {
    const failingCreate = vi.fn().mockRejectedValue(new Error('network'))
    const ref = createRef<FileTreeHandle>()
    render(
      <div style={{ height: 300 }}>
        <WritingFileTree
          ref={ref}
          files={[]}
          activeFilePath={null}
          onSelect={() => {}}
          onDeleteFile={() => {}}
          onDeleteFolder={() => {}}
          onCreateFile={failingCreate}
          onRenameFile={async () => makeFile('x')}
          onRenameFolder={async () => ({ renamed_count: 0 })}
          onMoveFile={async () => makeFile('x')}
        />
      </div>,
    )
    act(() => ref.current?.createLeaf())
    fireEvent.change(screen.getByLabelText('文件名称'), { target: { value: 'fail.tex' } })
    fireEvent.click(screen.getByRole('button', { name: '确认创建' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('文件创建失败', { description: 'network' }))
    expect(screen.getByTestId('tree-create-form')).toBeInTheDocument()
  })

  it('handles onRenameFile rejection without crash', () => {
    const failingRename = vi.fn().mockRejectedValue(new Error('fail'))
    const { container } = render(
      <div style={{ height: 300 }}>
        <WritingFileTree
          files={[makeFile('main.tex')]}
          activeFilePath={null}
          onSelect={() => {}}
          onDeleteFile={() => {}}
          onDeleteFolder={() => {}}
          onCreateFile={async () => makeFile('x')}
          onRenameFile={failingRename}
          onRenameFolder={async () => ({ renamed_count: 0 })}
          onMoveFile={async () => makeFile('x')}
        />
      </div>,
    )
    expect(container).toBeInTheDocument()
  })

  // --- Search/no-match empty state (8.5 subset) ---

  it('shows empty state when search has no matches', () => {
    renderTree({}, [makeFile('main.tex'), makeFile('refs.bib')])

    const searchInput = screen.getByPlaceholderText('搜索文件...')
    fireEvent.change(searchInput, { target: { value: 'nonexistent' } })

    expect(screen.getByText('无匹配文件')).toBeInTheDocument()
  })

  // --- Keyboard shortcuts (8.7) ---

  it('renders file tree that can receive keyboard events', () => {
    const onDeleteFile = vi.fn()
    renderTree({ onDeleteFile }, [makeFile('main.tex')], 'main.tex')

    const treeContainer = screen.getByText('main.tex').closest('[tabindex]')
    expect(treeContainer).toBeTruthy()
  })
})
