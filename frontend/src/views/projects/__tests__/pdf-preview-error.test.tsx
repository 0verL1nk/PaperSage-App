import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { PdfPreviewError } from '../pdf-preview-error'

describe('PdfPreviewError', () => {
  it('explains the failure in Chinese and offers both remedies', () => {
    render(<PdfPreviewError onRetryCompile={vi.fn()} onReload={vi.fn()} />)

    expect(screen.getByText('预览没能打开')).toBeTruthy()
    expect(screen.queryByText(/Failed to load PDF file/)).toBeNull()
    expect(screen.getByRole('button', { name: '重新编译' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '重试加载' })).toBeTruthy()
  })

  it('wires each button to its action', () => {
    const onRetryCompile = vi.fn()
    const onReload = vi.fn()
    render(<PdfPreviewError onRetryCompile={onRetryCompile} onReload={onReload} />)

    fireEvent.click(screen.getByRole('button', { name: '重新编译' }))
    fireEvent.click(screen.getByRole('button', { name: '重试加载' }))

    expect(onRetryCompile).toHaveBeenCalledTimes(1)
    expect(onReload).toHaveBeenCalledTimes(1)
  })
})
