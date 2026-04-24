import { Graphics } from 'pixi.js'

export class ViewportMask extends Graphics {
  setLayout(x: number, y: number, width: number, height: number) {
    this.clear()
    this.rect(x, y, Math.max(0, width), Math.max(0, height))
    this.fill({ color: 0xffffff })
  }
}