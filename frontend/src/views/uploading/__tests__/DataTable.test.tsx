import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { DataTable } from '../DataTable'

const actions = {
  onMove: vi.fn(),
  onRemark: vi.fn(),
  onDelete: vi.fn(),
  onPreview: vi.fn(),
}

describe('DataTable empty states', () => {
  it('空库给出居中的上传主按钮，而不是只留一句提示', async () => {
    const onUpload = vi.fn()
    render(<DataTable data={[]} actions={actions} totalCount={0} onClearFilters={vi.fn()} onUpload={onUpload} />)

    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByText(/第 1/)).not.toBeInTheDocument()
    expect(screen.getByText(/暂无资料/)).toBeInTheDocument()
    expect(screen.queryByText('没有匹配的结果')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '上传第一份资料' }))
    expect(onUpload).toHaveBeenCalledOnce()
  })

  it('有数据但被筛选掉时提供清除筛选', async () => {
    const onClearFilters = vi.fn()
    render(<DataTable data={[]} actions={actions} totalCount={3} onClearFilters={onClearFilters} onUpload={vi.fn()} />)

    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByText('上传第一份资料')).not.toBeInTheDocument()
    expect(screen.getByText('没有匹配的结果')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '清除搜索和筛选' }))
    expect(onClearFilters).toHaveBeenCalledOnce()
  })

  it('严格区分已上传、解析中、解析失败与可检索，不把已上传显示为可检索', () => {
    const docs = [
      { id: 'd1', name: '上传稿.pdf', type: 'application/pdf', size: 1024, status: 'uploaded', folderId: 'f1', sourceId: 's1' },
      { id: 'd2', name: '解析稿.pdf', type: 'application/pdf', size: 2048, status: 'processing', folderId: 'f1' },
      { id: 'd3', name: '失败稿.pdf', type: 'application/pdf', size: 3072, status: 'failed', folderId: 'f2' },
      { id: 'd4', name: '索引稿.md', type: 'text/markdown', size: 512, status: 'indexed', folderId: null },
    ]
    const folders = [
      { id: 'f1', name: '问卷', parentId: null },
      { id: 'f2', name: '原件', parentId: null },
    ]
    const { container } = render(
      <DataTable
        data={docs}
        folders={folders}
        activePreviewId="d1"
        actions={actions}
        totalCount={docs.length}
        onClearFilters={vi.fn()}
        onUpload={vi.fn()}
      />,
    )

    const uploadedRow = container.querySelector('[data-preview-id="d1"]')?.closest('tr')
    expect(uploadedRow).toHaveTextContent('已上传')
    expect(uploadedRow).not.toHaveTextContent('可检索')
    expect(uploadedRow).toHaveAttribute('data-preview-active', 'true')

    expect(container.querySelector('[data-preview-id="d2"]')?.closest('tr')).toHaveTextContent('解析中')
    expect(container.querySelector('[data-preview-id="d3"]')?.closest('tr')).toHaveTextContent('解析失败')
    expect(container.querySelector('[data-preview-id="d4"]')?.closest('tr')).toHaveTextContent('可检索')
  })

  it('同名文件显示所属文件夹等区分信息', () => {
    const docs = [
      { id: 'dup-1', name: '问卷汇总表.pdf', type: 'application/pdf', size: 1024, status: 'uploaded', folderId: 'f1', remark: '初稿' },
      { id: 'dup-2', name: '问卷汇总表.pdf', type: 'application/pdf', size: 2048, status: 'uploaded', folderId: 'f2', remark: '终稿' },
    ]
    const folders = [
      { id: 'f1', name: '春季调研', parentId: null },
      { id: 'f2', name: '秋季调研', parentId: null },
    ]
    render(
      <DataTable
        data={docs}
        folders={folders}
        actions={actions}
        totalCount={docs.length}
        onClearFilters={vi.fn()}
        onUpload={vi.fn()}
      />,
    )

    expect(screen.getByText(/同名文件 · 春季调研 · 初稿/)).toBeInTheDocument()
    expect(screen.getByText(/同名文件 · 秋季调研 · 终稿/)).toBeInTheDocument()
  })

  it('紧凑列表中同名同大小的预览按钮可按真实备注区分', async () => {
    const docs = ['初稿', '复核稿'].map((remark, index) => ({
      id: String(index), name: '样本表.txt', size: 512, type: 'text/plain', status: 'uploaded', remark,
    }))
    render(<DataTable compact data={docs} actions={actions} totalCount={2} onClearFilters={vi.fn()} onUpload={vi.fn()} />)
    expect(screen.getByRole('button', { name: /样本表.*初稿/ })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /样本表.*复核稿/ }))
    expect(actions.onPreview).toHaveBeenCalledWith(docs[1])
  })

  it('空文件夹提供返回全部资料入口', async () => {
    const onShowAll = vi.fn()
    render(
      <DataTable
        data={[]}
        folderSelected
        onShowAll={onShowAll}
        actions={actions}
        totalCount={0}
        onClearFilters={vi.fn()}
        onUpload={vi.fn()}
      />,
    )

    expect(screen.getByText('此文件夹暂无资料')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '返回全部资料' }))
    expect(onShowAll).toHaveBeenCalledOnce()
  })
})
