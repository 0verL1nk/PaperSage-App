import { describe, expect, it, vi } from 'vitest'

const pdfjs = { GlobalWorkerOptions: {} as { workerSrc?: string }, version: '5.4.296' }
vi.mock('react-pdf', () => ({ pdfjs }))

describe('pdf-js worker 配置', () => {
  it('把 workerSrc 指向本地打包的 worker，而不是公共 CDN', async () => {
    await import('../pdf-js')
    expect(pdfjs.GlobalWorkerOptions.workerSrc).toContain('pdf.worker.min.mjs')
    expect(pdfjs.GlobalWorkerOptions.workerSrc).not.toMatch(/unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com/)
  })
})
