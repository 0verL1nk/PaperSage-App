import { describe, expect, it } from 'vitest'
import { placePopover } from './popover-placement'

const base = {
  anchorX: 120,
  anchorY: 300,
  width: 320,
  height: 305,
  viewportWidth: 824,
  viewportHeight: 742,
}

describe('placePopover', () => {
  it('下方放得下时贴着锚点向下展开', () => {
    const placement = placePopover(base)
    expect(placement.top).toBe(300)
    expect(placement.maxHeight).toBeGreaterThanOrEqual(base.height)
  })

  it('824×742 锚点靠下时向上翻转，底边留在视口内', () => {
    // 验收复现：anchorY=582、浮层高约 305，旧逻辑 bottom=887.5。
    const placement = placePopover({ ...base, anchorY: 582 })
    expect(placement.top).toBe(582 - 305 - 12)
    expect(placement.top + base.height).toBeLessThanOrEqual(742)
  })

  it('两侧都放不下时选空间大的一侧并限高，按钮可内部滚动到达', () => {
    const placement = placePopover({ ...base, anchorY: 500, height: 600, viewportHeight: 640 })
    expect(placement.maxHeight).toBe(500 - 8)
    expect(placement.top).toBe(8)
    expect(placement.top + placement.maxHeight).toBeLessThanOrEqual(640)
  })

  it('水平方向不越过左右边距', () => {
    expect(placePopover({ ...base, anchorX: 800 }).left).toBe(824 - 320 - 8)
    expect(placePopover({ ...base, anchorX: -20 }).left).toBe(8)
  })
})