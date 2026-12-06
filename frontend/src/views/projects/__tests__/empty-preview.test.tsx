import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { EmptyPreview } from '../empty-preview'

describe('EmptyPreview', () => {
  it('runs a real compile from the empty preview instead of showing a dead button', () => {
    const onCompile = vi.fn()
    render(<EmptyPreview onCompile={onCompile} disabled={false} />)

    fireEvent.click(screen.getByRole('button', { name: '编译当前项目' }))

    expect(onCompile).toHaveBeenCalledTimes(1)
  })

  it('disables the compile action when compiling or the compiler is unsupported', () => {
    render(<EmptyPreview onCompile={vi.fn()} disabled />)

    expect(screen.getByRole('button', { name: '编译当前项目' })).toBeDisabled()
  })

  it('sets an honest first-compile expectation instead of promising minutes', () => {
    render(<EmptyPreview onCompile={vi.fn()} disabled={false} />)

    expect(screen.getByText(/第一次编译需要在本机准备 LaTeX 环境/)).toBeInTheDocument()
    expect(screen.getByText(/耗时取决于文档复杂度、网络与设备/)).toBeInTheDocument()
    expect(screen.queryByText(/1–3 分钟/)).not.toBeInTheDocument()
    expect(screen.queryByText(/几十秒/)).not.toBeInTheDocument()
    expect(screen.queryByText(/几秒即可/)).not.toBeInTheDocument()
  })
})
