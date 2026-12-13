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

    expect(screen.getByText(/暂无资料/)).toBeInTheDocument()
    expect(screen.queryByText('没有匹配的结果')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '上传第一份资料' }))
    expect(onUpload).toHaveBeenCalledOnce()
  })

  it('有数据但被筛选掉时提供清除筛选', async () => {
    const onClearFilters = vi.fn()
    render(<DataTable data={[]} actions={actions} totalCount={3} onClearFilters={onClearFilters} onUpload={vi.fn()} />)

    expect(screen.getByText('没有匹配的结果')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '清除搜索和筛选' }))
    expect(onClearFilters).toHaveBeenCalledOnce()
  })
})
