/**
 * 窄屏写作批注浮层落点：按浮层实际高度决定放锚点下方、向上翻转，还是限高内部滚动。
 * 之前用「视口高 - 160」猜高度，824×742 下把「采纳/忽略」推到屏幕外（HELE-69）。
 */
export interface PopoverPlacementInput {
  anchorX: number
  anchorY: number
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
}

export interface PopoverPlacement {
  left: number
  top: number
  maxHeight: number
}

const MARGIN = 8
const GAP = 12
const MIN_HEIGHT = 96

export function placePopover({
  anchorX, anchorY, width, height, viewportWidth, viewportHeight,
}: PopoverPlacementInput): PopoverPlacement {
  const spaceBelow = viewportHeight - MARGIN - anchorY
  const spaceAbove = anchorY - MARGIN
  let top: number
  let maxHeight: number
  if (height <= spaceBelow) {
    // 下方放得下：贴着锚点向下展开。
    top = anchorY
    maxHeight = spaceBelow
  } else if (height <= spaceAbove) {
    // 下方放不下、上方放得下：整体翻到锚点上方。
    top = anchorY - height - GAP
    maxHeight = spaceAbove
  } else if (spaceBelow >= spaceAbove) {
    // 两侧都放不下：选空间大的一侧，限高后内部滚动。
    top = anchorY
    maxHeight = spaceBelow
  } else {
    maxHeight = spaceAbove
    top = anchorY - maxHeight
  }
  return {
    left: Math.min(Math.max(MARGIN, anchorX), Math.max(MARGIN, viewportWidth - width - MARGIN)),
    top: Math.max(MARGIN, top),
    maxHeight: Math.max(MIN_HEIGHT, maxHeight),
  }
}