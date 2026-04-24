import { Graphics } from 'pixi.js'

export class Playhead extends Graphics {
  private viewportHeight = 0
  private leftGutter = 0
  private topGutter = 0
  private scrollX = 0
  private pixelsPerBeat = 1
  private beat = 0

  setLayout(height: number, leftGutter = this.leftGutter, topGutter = this.topGutter) {
    this.viewportHeight = Math.max(0, height)
    this.leftGutter = Math.max(0, leftGutter)
    this.topGutter = Math.max(0, topGutter)
    this.redraw()
  }

  setViewport(scrollX: number, pixelsPerBeat: number) {
    this.scrollX = scrollX
    this.pixelsPerBeat = Math.max(0.0001, pixelsPerBeat)
    this.redraw()
  }

  setBeat(beat: number) {
    this.beat = beat
    this.redraw()
  }

  private redraw() {
    this.clear()
    if (this.viewportHeight <= this.topGutter) {
      return
    }

    const x = this.leftGutter + (this.beat - this.scrollX) * this.pixelsPerBeat
    this.moveTo(x, this.topGutter)
      .lineTo(x, this.viewportHeight)
      .stroke({ color: 0xff4444, width: 2 })
  }
}