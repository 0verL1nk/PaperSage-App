/**
 * PDF.js setup — re-export from react-pdf's pdfjs instance.
 *
 * react-pdf bundles its own pdfjs-dist; using the same instance ensures
 * `instanceof PDFDataRangeTransport` checks work correctly across modules.
 */
import { pdfjs } from 'react-pdf'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

// worker 随 Vite 打进本地资源；公共 CDN 在国内常超时，会让 PDF 预览一直转圈。
pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

export const PDFJS = pdfjs

export const imageResourcesPath = '/images/pdfjs-dist/'

/** CJK CID fonts need PDF.js's Adobe character maps to extract and render text. */
export const pdfDocumentOptions = {
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
} as const

export const loadPdfDocumentFromUrl = (
  url: string,
  options: Record<string, unknown> = {},
) =>
  pdfjs.getDocument({
    url,
    disableAutoFetch: true,
    disableStream: false,
    isEvalSupported: false,
    enableXfa: false,
    ...options,
  } as Parameters<typeof pdfjs.getDocument>[0])
