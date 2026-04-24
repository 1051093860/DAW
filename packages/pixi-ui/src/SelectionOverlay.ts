import { Container, Graphics } from 'pixi.js'

export type SelectionOverlayMode = 'window' | 'crossing'

interface OverlayRect {
  x: number
  y: number
  width: number
  height: number
}

export class SelectionOverlay extends Container {
  private readonly marquee = new Graphics()
  private readonly ghosts = new Graphics()

  constructor() {
    super()
    this.addChild(this.ghosts, this.marquee)
  }

  drawMarquee(rect: OverlayRect, mode: SelectionOverlayMode) {
    const color = mode === 'crossing' ? 0x66d98f : 0x8ab4ff
    this.marquee.clear()
    this.marquee.rect(rect.x, rect.y, rect.width, rect.height)
    this.marquee.fill({ color, alpha: mode === 'crossing' ? 0.12 : 0.16 })

    if (mode === 'crossing') {
      this.drawCrossingFrame(rect, color)
      return
    }

    this.marquee.roundRect(rect.x, rect.y, rect.width, rect.height, 2)
    this.marquee.stroke({ color, width: 1.25 })
    this.marquee.roundRect(rect.x + 2, rect.y + 2, Math.max(0, rect.width - 4), Math.max(0, rect.height - 4), 2)
    this.marquee.stroke({ color: 0xd7e6ff, width: 0.6, alpha: 0.55 })
    this.drawCornerTicks(rect, color)
  }

  clearMarquee() {
    this.marquee.clear()
  }

  drawGhostRects(rects: OverlayRect[]) {
    this.ghosts.clear()
    for (const rect of rects) {
      this.ghosts.roundRect(rect.x, rect.y, rect.width, rect.height, 2)
      this.ghosts.fill({ color: 0x8ab4ff, alpha: 0.22 })
      this.ghosts.stroke({ color: 0xb8d0ff, width: 1 })
    }
  }

  clearGhosts() {
    this.ghosts.clear()
  }

  clearAll() {
    this.clearGhosts()
    this.clearMarquee()
  }

  private drawCrossingFrame(rect: OverlayRect, color: number) {
    this.drawDashedLine(rect.x, rect.y, rect.x + rect.width, rect.y, color)
    this.drawDashedLine(rect.x, rect.y + rect.height, rect.x + rect.width, rect.y + rect.height, color)
    this.drawDashedLine(rect.x, rect.y, rect.x, rect.y + rect.height, color)
    this.drawDashedLine(rect.x + rect.width, rect.y, rect.x + rect.width, rect.y + rect.height, color)

    const hatchSpacing = 12
    for (let offset = -rect.height; offset < rect.width; offset += hatchSpacing) {
      const startX = Math.max(rect.x, rect.x + offset)
      const startY = Math.max(rect.y, rect.y - offset)
      const endX = Math.min(rect.x + rect.width, rect.x + offset + rect.height)
      const endY = Math.min(rect.y + rect.height, rect.y - offset + rect.height)
      this.marquee.moveTo(startX, startY)
        .lineTo(endX, endY)
        .stroke({ color, width: 0.5, alpha: 0.18 })
    }
  }

  private drawCornerTicks(rect: OverlayRect, color: number) {
    const tick = Math.min(10, rect.width / 2, rect.height / 2)
    if (tick <= 0) {
      return
    }

    this.marquee.moveTo(rect.x, rect.y + tick)
      .lineTo(rect.x, rect.y)
      .lineTo(rect.x + tick, rect.y)
      .stroke({ color, width: 1.4 })
    this.marquee.moveTo(rect.x + rect.width - tick, rect.y)
      .lineTo(rect.x + rect.width, rect.y)
      .lineTo(rect.x + rect.width, rect.y + tick)
      .stroke({ color, width: 1.4 })
    this.marquee.moveTo(rect.x, rect.y + rect.height - tick)
      .lineTo(rect.x, rect.y + rect.height)
      .lineTo(rect.x + tick, rect.y + rect.height)
      .stroke({ color, width: 1.4 })
    this.marquee.moveTo(rect.x + rect.width - tick, rect.y + rect.height)
      .lineTo(rect.x + rect.width, rect.y + rect.height)
      .lineTo(rect.x + rect.width, rect.y + rect.height - tick)
      .stroke({ color, width: 1.4 })
  }

  private drawDashedLine(x1: number, y1: number, x2: number, y2: number, color: number) {
    const dash = 6
    const gap = 4
    const dx = x2 - x1
    const dy = y2 - y1
    const length = Math.hypot(dx, dy)
    if (length <= 0) {
      return
    }

    const ux = dx / length
    const uy = dy / length
    for (let distance = 0; distance < length; distance += dash + gap) {
      const start = distance
      const end = Math.min(distance + dash, length)
      this.marquee.moveTo(x1 + ux * start, y1 + uy * start)
        .lineTo(x1 + ux * end, y1 + uy * end)
        .stroke({ color, width: 1.25 })
    }
  }
}