import { describe, expect, it } from 'vitest'
import {
  MIN_MARKER_SIZE_PX,
  clientPointToPdfPoint,
  pageSize,
  regionToCssBox,
  supportsPreciseNavigation,
} from './coordinates'

const LETTER = { rotate: 0, view: [0, 0, 612, 792] }

describe('supportsPreciseNavigation', () => {
  it('accepts an unrotated page with a zero MediaBox origin', () => {
    expect(supportsPreciseNavigation(LETTER)).toBe(true)
    expect(supportsPreciseNavigation({ rotate: 360, view: [0, 0, 595, 842] })).toBe(true)
  })

  it('rejects rotated pages and cropped MediaBoxes', () => {
    expect(supportsPreciseNavigation({ ...LETTER, rotate: 90 })).toBe(false)
    expect(supportsPreciseNavigation({ ...LETTER, rotate: -90 })).toBe(false)
    expect(supportsPreciseNavigation({ ...LETTER, view: [10, 20, 612, 792] })).toBe(false)
  })
})

describe('pageSize', () => {
  it('derives the page size from the MediaBox', () => {
    expect(pageSize(LETTER)).toEqual({ width: 612, height: 792 })
  })
})

describe('clientPointToPdfPoint', () => {
  const rect = { left: 100, top: 50, width: 306, height: 396 }

  it('converts through the measured rect so zoom cannot skew the result', () => {
    // Half-way across and a quarter down a 612x792 page.
    expect(clientPointToPdfPoint(rect, { x: 253, y: 149 }, { width: 612, height: 792 }))
      .toEqual({ x: 306, y: 198 })
  })

  it('clamps a pointer that lands outside the page', () => {
    expect(clientPointToPdfPoint(rect, { x: 0, y: 0 }, { width: 612, height: 792 }))
      .toEqual({ x: 0, y: 0 })
    expect(clientPointToPdfPoint(rect, { x: 9999, y: 9999 }, { width: 612, height: 792 }))
      .toEqual({ x: 612, y: 792 })
  })

  it('does not divide by a zero-sized rect', () => {
    expect(clientPointToPdfPoint({ left: 0, top: 0, width: 0, height: 0 }, { x: 5, y: 5 }, { width: 612, height: 792 }))
      .toEqual({ x: 0, y: 0 })
  })
})

describe('regionToCssBox', () => {
  it('scales PDF points by the render scale', () => {
    expect(regionToCssBox({ page: 1, x: 10, y: 20, width: 100, height: 30 }, 2))
      .toEqual({ left: 20, top: 40, width: 200, height: 60 })
  })

  it('gives a zero-size marker a visible minimum box', () => {
    const box = regionToCssBox({ page: 1, x: 10, y: 20, width: 0, height: 0 }, 1)
    expect(box.width).toBe(MIN_MARKER_SIZE_PX)
    expect(box.height).toBe(MIN_MARKER_SIZE_PX)
  })
})
