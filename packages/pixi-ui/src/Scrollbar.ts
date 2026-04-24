import { Container, Graphics, type FederatedPointerEvent } from 'pixi.js'

export type ScrollbarOrientation = 'horizontal' | 'vertical'

interface PointLike {
  x: number
  y: number
}

interface ScrollbarOptions {
  orientation: ScrollbarOrientation
  onChange: (value: number) => void
  getGlobalPointFromClient: (clientX: number, clientY: number) => PointLike
  minThumbSize?: number
  thickness?: number
  trackColor?: number
  thumbColor?: number
  thumbHoverColor?: number
}

export class Scrollbar extends Container {
  private readonly track = new Graphics()
  private readonly thumb = new Graphics()
  private readonly orientation: ScrollbarOrientation
  private readonly onChange: (value: number) => void
  private readonly getGlobalPointFromClient: (clientX: number, clientY: number) => PointLike
  private readonly minThumbSize: number
  private readonly trackColor: number
  private readonly thumbColor: number
  private readonly thumbHoverColor: number
  private thickness: number
  private length = 0
  private contentSize = 1
  private viewportSize = 1
  private value = 0
  private hoverThumb = false
  private dragOffset = 0

  constructor({
    orientation,
    onChange,
    getGlobalPointFromClient,
    minThumbSize = 28,
    thickness = 8,
    trackColor = 0xffffff,
    thumbColor = 0x7ea6e8,
    thumbHoverColor = 0x9ec0ff,
  }: ScrollbarOptions) {
    super()
    this.orientation = orientation
    this.onChange = onChange
    this.getGlobalPointFromClient = getGlobalPointFromClient
    this.minThumbSize = minThumbSize
    this.thickness = thickness
    this.trackColor = trackColor
    this.thumbColor = thumbColor
    this.thumbHoverColor = thumbHoverColor

    this.addChild(this.track, this.thumb)

    this.track.eventMode = 'static'
    this.track.cursor = 'pointer'
    this.track.on('pointerdown', this.handleTrackPointerDown)

    this.thumb.eventMode = 'static'
    this.thumb.cursor = 'pointer'
    this.thumb.on('pointerdown', this.handleThumbPointerDown)
    this.thumb.on('pointerover', this.handleThumbPointerOver)
    this.thumb.on('pointerout', this.handleThumbPointerOut)

    this.redraw()
  }

  override destroy(options?: Parameters<Container['destroy']>[0]) {
    window.removeEventListener('pointermove', this.handleWindowPointerMove)
    window.removeEventListener('pointerup', this.handleWindowPointerUp)
    super.destroy(options)
  }

  setLayout(x: number, y: number, length: number, thickness = this.thickness) {
    this.position.set(x, y)
    this.length = Math.max(0, length)
    this.thickness = Math.max(2, thickness)
    this.redraw()
  }

  setMetrics(contentSize: number, viewportSize: number, value: number) {
    this.contentSize = Math.max(1, contentSize)
    this.viewportSize = Math.max(0, viewportSize)
    this.value = this.clampValue(value)
    this.redraw()
  }

  private readonly handleTrackPointerDown = (event: FederatedPointerEvent) => {
    event.stopPropagation()
    const localPoint = this.getLocalPointFromEvent(event)
    const position = this.orientation === 'horizontal' ? localPoint.x : localPoint.y
    this.updateFromTrackPosition(position, this.getThumbSize() / 2)
  }

  private readonly handleThumbPointerDown = (event: FederatedPointerEvent) => {
    event.stopPropagation()
    const localPoint = this.getLocalPointFromEvent(event)
    this.dragOffset = this.orientation === 'horizontal' ? localPoint.x - this.thumb.x : localPoint.y - this.thumb.y
    window.addEventListener('pointermove', this.handleWindowPointerMove)
    window.addEventListener('pointerup', this.handleWindowPointerUp, { once: true })
  }

  private readonly handleThumbPointerOver = () => {
    this.hoverThumb = true
    this.redraw()
  }

  private readonly handleThumbPointerOut = () => {
    this.hoverThumb = false
    this.redraw()
  }

  private readonly handleWindowPointerMove = (event: PointerEvent) => {
    const localPoint = this.getLocalPointFromClient(event.clientX, event.clientY)
    const position = this.orientation === 'horizontal' ? localPoint.x : localPoint.y
    this.updateFromTrackPosition(position, this.dragOffset)
  }

  private readonly handleWindowPointerUp = () => {
    window.removeEventListener('pointermove', this.handleWindowPointerMove)
    window.removeEventListener('pointerup', this.handleWindowPointerUp)
  }

  private updateFromTrackPosition(position: number, dragOffset: number) {
    const thumbSize = this.getThumbSize()
    const maxValue = this.getMaxValue()
    const usableLength = this.length - thumbSize

    if (usableLength <= 0 || maxValue <= 0) {
      this.value = 0
      this.onChange(0)
      this.redraw()
      return
    }

    const thumbPosition = clamp(position - dragOffset, 0, usableLength)
    const nextValue = (thumbPosition / usableLength) * maxValue
    this.value = this.clampValue(nextValue)
    this.onChange(this.value)
    this.redraw()
  }

  private getLocalPointFromEvent(event: FederatedPointerEvent) {
    return this.toLocal({ x: event.globalX, y: event.globalY })
  }

  private getLocalPointFromClient(clientX: number, clientY: number) {
    const globalPoint = this.getGlobalPointFromClient(clientX, clientY)
    return this.toLocal(globalPoint)
  }

  private getMaxValue() {
    return Math.max(0, this.contentSize - this.viewportSize)
  }

  private getThumbSize() {
    if (this.length <= 0) {
      return 0
    }

    if (this.getMaxValue() <= 0) {
      return this.length
    }

    const ratio = this.viewportSize / this.contentSize
    return Math.min(this.length, Math.max(this.minThumbSize, this.length * ratio))
  }

  private getThumbOffset() {
    const thumbSize = this.getThumbSize()
    const maxValue = this.getMaxValue()
    if (this.length <= thumbSize || maxValue <= 0) {
      return 0
    }

    return ((this.length - thumbSize) * this.value) / maxValue
  }

  private clampValue(value: number) {
    return clamp(value, 0, this.getMaxValue())
  }

  private redraw() {
    this.visible = this.length > 0

    this.track.clear()
    this.thumb.clear()

    if (this.length <= 0) {
      return
    }

    const radius = this.thickness / 2

    if (this.orientation === 'horizontal') {
      this.track.roundRect(0, 0, this.length, this.thickness, radius)
      this.track.fill({ color: this.trackColor, alpha: 0.08 })

      this.thumb.x = this.getThumbOffset()
      this.thumb.y = 0
      this.thumb.roundRect(0, 0, this.getThumbSize(), this.thickness, radius)
      this.thumb.fill({ color: this.hoverThumb ? this.thumbHoverColor : this.thumbColor })
      return
    }

    this.track.roundRect(0, 0, this.thickness, this.length, radius)
    this.track.fill({ color: this.trackColor, alpha: 0.08 })

    this.thumb.x = 0
    this.thumb.y = this.getThumbOffset()
    this.thumb.roundRect(0, 0, this.thickness, this.getThumbSize(), radius)
    this.thumb.fill({ color: this.hoverThumb ? this.thumbHoverColor : this.thumbColor })
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}