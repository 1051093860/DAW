import { Graphics, Rectangle } from 'pixi.js'

export class HitSurface extends Graphics {
  constructor() {
    super()
    this.eventMode = 'static'
  }

  setLayout(x: number, y: number, width: number, height: number) {
    const nextWidth = Math.max(0, width)
    const nextHeight = Math.max(0, height)

    this.clear()
    this.rect(x, y, nextWidth, nextHeight)
    this.fill({ color: 0x000000, alpha: 0 })
    this.hitArea = new Rectangle(x, y, nextWidth, nextHeight)
  }

  setCursor(cursor: string) {
    this.cursor = cursor
  }
}