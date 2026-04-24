import { Graphics } from 'pixi.js'

interface PointLike {
  x: number
  y: number
}

interface ScrollbarCornerOptions {
  getGlobalPointFromClient?: (clientX: number, clientY: number) => PointLike
  onDrag?: (deltaX: number, deltaY: number) => void
}

export class ScrollbarCorner extends Graphics {
  private size = 0
  private hovered = false
  private dragging = false
  private readonly getGlobalPointFromClient?: (clientX: number, clientY: number) => PointLike
  private readonly onDrag?: (deltaX: number, deltaY: number) => void
  private previousPoint: PointLike | null = null

  constructor({ getGlobalPointFromClient, onDrag }: ScrollbarCornerOptions = {}) {
    super()
    this.getGlobalPointFromClient = getGlobalPointFromClient
    this.onDrag = onDrag
    this.eventMode = 'static'
    this.cursor = 'move'
    this.on('pointerdown', this.handlePointerDown)
    this.on('pointerover', this.handlePointerOver)
    this.on('pointerout', this.handlePointerOut)
  }

  setLayout(x: number, y: number, size: number) {
    this.position.set(x, y)
    this.size = Math.max(0, size)
    this.redraw()
  }

  private redraw() {
    this.clear()
    this.visible = this.size > 0
    if (this.size <= 0) {
      return
    }

    const radius = Math.max(2, this.size / 2)
    const fillAlpha = this.dragging ? 0.26 : this.hovered ? 0.17 : 0.08
    const strokeAlpha = this.dragging ? 0.42 : this.hovered ? 0.28 : 0.16
    const gripAlpha = this.dragging ? 0.8 : this.hovered ? 0.58 : 0.34
    this.roundRect(0, 0, this.size, this.size, radius)
    this.fill({ color: 0xffffff, alpha: fillAlpha })
    this.stroke({ color: 0xffffff, alpha: strokeAlpha, width: 1 })

    const inset = Math.max(2, this.size * 0.28)
    const step = Math.max(2, this.size * 0.16)
    for (let index = 0; index < 3; index++) {
      const offset = inset + index * step
      this.moveTo(offset, this.size - inset)
        .lineTo(this.size - inset, offset)
        .stroke({ color: 0xffffff, alpha: gripAlpha - index * 0.12, width: 1 })
    }
  }

  private readonly handlePointerDown = () => {
    if (!this.onDrag || !this.getGlobalPointFromClient) {
      return
    }

    this.dragging = true
    this.redraw()
    this.previousPoint = null
    window.addEventListener('pointermove', this.handleWindowPointerMove)
    window.addEventListener('pointerup', this.handleWindowPointerUp, { once: true })
  }

  private readonly handlePointerOver = () => {
    this.hovered = true
    this.redraw()
  }

  private readonly handlePointerOut = () => {
    if (this.dragging) {
      return
    }

    this.hovered = false
    this.redraw()
  }

  private readonly handleWindowPointerMove = (event: PointerEvent) => {
    if (!this.onDrag || !this.getGlobalPointFromClient) {
      return
    }

    const point = this.getGlobalPointFromClient(event.clientX, event.clientY)
    if (!this.previousPoint) {
      this.previousPoint = point
      return
    }

    this.onDrag(point.x - this.previousPoint.x, point.y - this.previousPoint.y)
    this.previousPoint = point
  }

  private readonly handleWindowPointerUp = () => {
    window.removeEventListener('pointermove', this.handleWindowPointerMove)
    window.removeEventListener('pointerup', this.handleWindowPointerUp)
    this.dragging = false
    this.hovered = false
    this.previousPoint = null
    this.redraw()
  }
}