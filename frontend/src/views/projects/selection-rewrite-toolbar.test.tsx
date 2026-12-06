import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { SelectionRewriteToolbar } from './selection-rewrite-toolbar'

function setup(overrides: Partial<React.ComponentProps<typeof SelectionRewriteToolbar>> = {}) {
  const props = {
    variant: 'floating' as const,
    position: { top: 10, left: 10 },
    busy: false,
    onClose: vi.fn(),
    onRewrite: vi.fn(),
    ...overrides,
  }
  render(<SelectionRewriteToolbar {...props} />)
  return props
}

describe('SelectionRewriteToolbar', () => {
  it('offers the four rewrite modes and reports the chosen one', () => {
    const props = setup()
    for (const label of ['学术润色', '逻辑扩写', '精简降冗', '自定义改写']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
    }
    fireEvent.click(screen.getByRole('button', { name: '逻辑扩写' }))
    expect(props.onRewrite).toHaveBeenCalledWith('expand', undefined)
  })

  it('requires an instruction before submitting a custom rewrite', () => {
    const props = setup()
    fireEvent.click(screen.getByRole('button', { name: '自定义改写' }))
    const submit = screen.getByRole('button', { name: /开始改写/ })
    expect(submit).toBeDisabled()

    fireEvent.change(screen.getByLabelText('改写要求'), { target: { value: '改得更简洁，保留引用' } })
    fireEvent.click(submit)
    expect(props.onRewrite).toHaveBeenCalledWith('custom', '改得更简洁，保留引用')
  })

  it('closes on Escape', () => {
    const props = setup()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalled()
  })

  it('shows progress and blocks actions while generating', () => {
    setup({ busy: true })
    expect(screen.getByRole('status')).toHaveTextContent('正在生成改写建议')
    expect(screen.getByRole('button', { name: '学术润色' })).toBeDisabled()
  })

  it('locks the modes and offers a sign-in entry for guests instead of doing nothing', () => {
    setup({ guest: true })
    expect(screen.getByRole('button', { name: '学术润色' })).toBeDisabled()
    expect(screen.getByText(/改写需要登录账号/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '去登录' })).toHaveAttribute('href', '/auth')
  })
})
