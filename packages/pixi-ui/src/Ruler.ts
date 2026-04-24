import { Container, Graphics, Text } from 'pixi.js'

interface RulerOptions {
  getLabel?: (measureIndex: number, beatOffset: number) => string
  backgroundColor?: number
  alternateBackgroundColor?: number
  lineColor?: number
  barLineColor?: number
  beatLineColor?: number
  textColor?: number
  height?: number
  minSubdivisionWidth?: number
}

type TimeSignature = [number, number]

const DEFAULT_TIME_SIGNATURE: TimeSignature = [4, 4]
const SUBDIVISION_FACTORS = [1, 0.5, 0.25, 1 / 3, 0.125, 1 / 6, 1 / 12]

export class Ruler extends Container {
  private readonly background = new Graphics()
  private readonly marks = new Graphics()
  private readonly labels = new Container()
  private readonly getLabel: (measureIndex: number, beatOffset: number) => string
  private readonly backgroundColor: number
  private readonly alternateBackgroundColor: number
  private readonly lineColor: number
  private readonly barLineColor: number
  private readonly beatLineColor: number
  private readonly textColor: number
  private readonly minSubdivisionWidth: number
  private rulerHeight = 22
  private rulerWidth = 0
  private offset = 0
  private pixelsPerBeat = 1
  private timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE

  constructor({
    getLabel = (measureIndex) => `${measureIndex + 1}`,
    backgroundColor = 0x202020,
    alternateBackgroundColor = 0x252525,
    lineColor = 0x555555,
    barLineColor = 0x787878,
    beatLineColor = 0x666666,
    textColor = 0xd0d0d0,
    height = 22,
    minSubdivisionWidth = 12,
  }: RulerOptions = {}) {
    super()
    this.getLabel = getLabel
    this.backgroundColor = backgroundColor
    this.alternateBackgroundColor = alternateBackgroundColor
    this.lineColor = lineColor
    this.barLineColor = barLineColor
    this.beatLineColor = beatLineColor
    this.textColor = textColor
    this.rulerHeight = height
    this.minSubdivisionWidth = minSubdivisionWidth

    this.addChild(this.background, this.marks, this.labels)
  }

  setLayout(x: number, y: number, width: number, height = this.rulerHeight) {
    this.position.set(x, y)
    this.rulerWidth = Math.max(0, width)
    this.rulerHeight = Math.max(12, height)
    this.redraw()
  }

  setViewport(offset: number, pixelsPerBeat: number, timeSignature: TimeSignature = this.timeSignature) {
    this.offset = offset
    this.pixelsPerBeat = Math.max(pixelsPerBeat, 0.0001)
    this.timeSignature = normalizeTimeSignature(timeSignature)
    this.redraw()
  }

  private redraw() {
    this.visible = this.rulerWidth > 0
    this.background.clear()
    this.marks.clear()
    this.labels.removeChildren().forEach((child) => child.destroy())

    if (this.rulerWidth <= 0) {
      return
    }

    this.background.rect(0, 0, this.rulerWidth, this.rulerHeight)
    this.background.fill({ color: this.backgroundColor })

    const [numerator, denominator] = this.timeSignature
    const beatLength = 4 / denominator
    const measureLength = numerator * beatLength
    const visibleBeatEnd = this.offset + this.rulerWidth / this.pixelsPerBeat

    this.drawMeasureBackgrounds(measureLength, visibleBeatEnd)

    const beatStart = Math.floor(this.offset / beatLength) * beatLength
    const beatEnd = Math.ceil(visibleBeatEnd / beatLength) * beatLength
    for (let beat = beatStart; beat <= beatEnd + 1e-6; beat += beatLength) {
      const x = (beat - this.offset) * this.pixelsPerBeat
      const inMeasureBeat = modulo(beat, measureLength)
      const isMeasureStart = isNearZero(inMeasureBeat)
      const lineHeight = isMeasureStart ? this.rulerHeight : Math.max(9, this.rulerHeight * 0.58)

      this.marks.moveTo(x, this.rulerHeight)
        .lineTo(x, this.rulerHeight - lineHeight)
        .stroke({ color: isMeasureStart ? this.barLineColor : this.beatLineColor, width: isMeasureStart ? 1.2 : 0.8 })

      if (!isMeasureStart || x > this.rulerWidth || x < -40) {
        continue
      }

      const measureIndex = Math.max(0, Math.floor(beat / measureLength))
      const label = new Text({
        text: this.getLabel(measureIndex, beat),
        style: {
          fontSize: 10,
          fill: this.textColor,
        },
      })
      label.x = x + 4
      label.y = 4
      this.labels.addChild(label)
    }

    this.drawSubdivisionMarks(beatLength, measureLength, visibleBeatEnd)

    this.marks.moveTo(0, this.rulerHeight - 0.5)
      .lineTo(this.rulerWidth, this.rulerHeight - 0.5)
      .stroke({ color: this.lineColor, width: 1 })
  }

  private drawMeasureBackgrounds(measureLength: number, visibleBeatEnd: number) {
    const measureStart = Math.floor(this.offset / measureLength)
    const measureEnd = Math.ceil(visibleBeatEnd / measureLength)

    for (let measureIndex = measureStart; measureIndex <= measureEnd; measureIndex++) {
      const startBeat = measureIndex * measureLength
      const endBeat = startBeat + measureLength
      const x = (startBeat - this.offset) * this.pixelsPerBeat
      const nextX = (endBeat - this.offset) * this.pixelsPerBeat
      const width = nextX - x

      if (width <= 0 || nextX < 0 || x > this.rulerWidth) {
        continue
      }

      this.background.rect(x, 0, width, this.rulerHeight)
      this.background.fill({
        color: measureIndex % 2 === 0 ? this.backgroundColor : this.alternateBackgroundColor,
      })
    }
  }

  private drawSubdivisionMarks(beatLength: number, measureLength: number, visibleBeatEnd: number) {
    const subdivisionFactor = this.pickSubdivisionFactor(beatLength)
    if (subdivisionFactor >= 1) {
      return
    }

    const subdivisionLength = beatLength * subdivisionFactor
    const start = Math.floor(this.offset / subdivisionLength) * subdivisionLength
    const end = Math.ceil(visibleBeatEnd / subdivisionLength) * subdivisionLength

    for (let beat = start; beat <= end + 1e-6; beat += subdivisionLength) {
      const beatInMeasure = modulo(beat, measureLength)
      if (isNearZero(beatInMeasure) || isNearZero(modulo(beat, beatLength))) {
        continue
      }

      const x = (beat - this.offset) * this.pixelsPerBeat
      this.marks.moveTo(x, this.rulerHeight)
        .lineTo(x, this.rulerHeight - Math.max(6, this.rulerHeight * 0.32))
        .stroke({ color: this.lineColor, width: 0.5, alpha: 0.8 })
    }
  }

  private pickSubdivisionFactor(beatLength: number) {
    for (const factor of SUBDIVISION_FACTORS) {
      if (beatLength * factor * this.pixelsPerBeat >= this.minSubdivisionWidth) {
        return factor
      }
    }

    return 1
  }
}

function normalizeTimeSignature(timeSignature: TimeSignature): TimeSignature {
  const numerator = Math.max(1, Math.floor(timeSignature[0] || DEFAULT_TIME_SIGNATURE[0]))
  const denominator = Math.max(1, Math.floor(timeSignature[1] || DEFAULT_TIME_SIGNATURE[1]))
  return [numerator, denominator]
}

function modulo(value: number, base: number) {
  return ((value % base) + base) % base
}

function isNearZero(value: number) {
  return Math.abs(value) < 1e-6
}