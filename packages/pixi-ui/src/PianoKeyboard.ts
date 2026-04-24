import { Container, Graphics, Text } from 'pixi.js'

const WHITE_KEYS = [0, 2, 4, 5, 7, 9, 11]

interface PianoKeyboardOptions {
  width?: number
  topGutter?: number
  totalPitches?: number
  getPitchLabel?: (pitch: number) => string
}

export class PianoKeyboard extends Container {
  private readonly keys = new Graphics()
  private readonly labels = new Container()
  private viewportHeight = 0
  private keyboardWidth: number
  private topGutter: number
  private totalPitches: number
  private scrollPitch = 0
  private keyHeight = 12
  private readonly getPitchLabel: (pitch: number) => string

  constructor({
    width = 84,
    topGutter = 0,
    totalPitches = 128,
    getPitchLabel = (pitch) => `${pitch}`,
  }: PianoKeyboardOptions = {}) {
    super()
    this.keyboardWidth = width
    this.topGutter = topGutter
    this.totalPitches = totalPitches
    this.getPitchLabel = getPitchLabel
    this.addChild(this.keys, this.labels)
  }

  setLayout(width: number, height: number, topGutter = this.topGutter) {
    this.keyboardWidth = Math.max(0, width)
    this.viewportHeight = Math.max(0, height)
    this.topGutter = Math.max(0, topGutter)
    this.redraw()
  }

  setViewport(scrollPitch: number, keyHeight: number) {
    this.scrollPitch = scrollPitch
    this.keyHeight = Math.max(1, keyHeight)
    this.redraw()
  }

  private redraw() {
    this.keys.clear()
    this.labels.removeChildren().forEach((child) => child.destroy())

    if (this.keyboardWidth <= 0 || this.viewportHeight <= this.topGutter) {
      return
    }

    for (let pitch = 0; pitch < this.totalPitches; pitch++) {
      const y = this.topGutter + (this.totalPitches - 1 - pitch - this.scrollPitch) * this.keyHeight
      if (y < this.topGutter - this.keyHeight || y > this.viewportHeight) {
        continue
      }

      const semitone = pitch % 12
      const isWhite = WHITE_KEYS.includes(semitone)
      const keyWidth = isWhite ? this.keyboardWidth : Math.floor(this.keyboardWidth * 0.7)

      this.keys.rect(0, y, keyWidth, this.keyHeight - 0.5)
      this.keys.fill({ color: isWhite ? 0xf0f0f0 : 0x222222 })

      const label = new Text({
        text: this.getPitchLabel(pitch),
        style: {
          fontSize: 10,
          fill: isWhite ? 0x222222 : 0xe0e0e0,
        },
      })
      label.x = 4
      label.y = y + 1
      this.labels.addChild(label)
    }
  }
}