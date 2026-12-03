import type { PdfLocation } from './upstream/types'

/**
 * Coordinate contract between SyncTeX, PDF.js and the DOM.
 *
 * The parser reports PDF points (bp) with the origin at the page's top-left at
 * scale 1. Click positions are converted through the rendered element's measured
 * rect rather than the current zoom level, so rounding in the zoom pipeline
 * cannot accumulate into a visible offset.
 */

/** The subset of pdf.js `PDFPageProxy` this module needs. */
export interface PdfPageBox {
  rotate: number
  /** `[x0, y0, x1, y1]` in PDF user space. */
  view: readonly number[]
}

/** A non-zero MediaBox origin or a rotated page would need a transform we do not apply. */
export function supportsPreciseNavigation(box: PdfPageBox): boolean {
  return ((box.rotate % 360) + 360) % 360 === 0
    && box.view.length === 4
    && box.view[0] === 0
    && box.view[1] === 0
}

export function pageSize(box: PdfPageBox): { width: number; height: number } {
  return { width: box.view[2] - box.view[0], height: box.view[3] - box.view[1] }
}

export interface ClientRectLike {
  left: number
  top: number
  width: number
  height: number
}

/** Maps a pointer position inside the rendered page to scale-1 PDF points. */
export function clientPointToPdfPoint(
  rect: ClientRectLike,
  client: { x: number; y: number },
  size: { width: number; height: number },
): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
  const x = ((client.x - rect.left) / rect.width) * size.width
  const y = ((client.y - rect.top) / rect.height) * size.height
  return {
    x: Math.min(Math.max(x, 0), size.width),
    y: Math.min(Math.max(y, 0), size.height),
  }
}

/** A SyncTeX region can be a zero-size marker; give it something to see. */
export const MIN_MARKER_SIZE_PX = 2

/** Region → CSS box inside a page wrapper rendered at `renderScale`. */
export function regionToCssBox(
  region: PdfLocation,
  renderScale: number,
): { left: number; top: number; width: number; height: number } {
  return {
    left: region.x * renderScale,
    top: region.y * renderScale,
    width: Math.max(region.width * renderScale, MIN_MARKER_SIZE_PX),
    height: Math.max(region.height * renderScale, MIN_MARKER_SIZE_PX),
  }
}
