import { Graphics } from 'pixi.js'

type TimeSignature = [number, number]

interface TimeGridOptions {
  backgroundColor?: number
  alternateBackgroundColor?: number
  barLineColor?: number
  beatLineColor?: number
  rowLineColor?: number
  rowLineWidth?: number
  barLineWidth?: number
  beatLineWidth?: number
  measureAlpha?: number
  rowLineStartX?: number
}

interface TimeGridViewport {
  scrollX: number
  pixelsPerBeat: number
  timeSignature: TimeSignature
  leftGutter?: number
  topGutter?: number
  rowLines?: number[]
}

const DEFAULT_TIME_SIGNATURE: TimeSignature = [4, 4]

export class TimeGrid extends Graphics {
  private gridWidth = 0
  private gridHeight = 0
  private scrollX = 0
  private pixelsPerBeat = 1
  private timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE
  private leftGutter = 0
  private topGutter = 0
  private rowLines: number[] = []
  private readonly backgroundColor: number
  private readonly alternateBackgroundColor: number
  private readonly barLineColor: number
  private readonly beatLineColor: number
  private readonly rowLineColor: number
  private readonly rowLineWidth: number
  private readonly barLineWidth: number
  private readonly beatLineWidth: number
  private readonly measureAlpha: number
  private readonly rowLineStartX: number | null

  constructor({
    backgroundColor = 0x202020,
    alternateBackgroundColor = 0x272727,
    barLineColor = 0x444444,
    beatLineColor = 0x2a2a2a,
    rowLineColor = 0x2a2a2a,
    rowLineWidth = 0.5,
    barLineWidth = 1,
    beatLineWidth = 0.5,
    measureAlpha = 0.45,
    rowLineStartX,
  }: TimeGridOptions = {}) {
    super()
    this.backgroundColor = backgroundColor
    this.alternateBackgroundColor = alternateBackgroundColor
    this.barLineColor = barLineColor
    this.beatLineColor = beatLineColor
    this.rowLineColor = rowLineColor
    this.rowLineWidth = rowLineWidth
    this.barLineWidth = barLineWidth
    this.beatLineWidth = beatLineWidth
    this.measureAlpha = measureAlpha
    this.rowLineStartX = typeof rowLineStartX === 'number' ? rowLineStartX : null
  }

  setLayout(width: number, height: number) {
    this.gridWidth = Math.max(0, width)
    this.gridHeight = Math.max(0, height)
    this.redraw()
  }

  setViewport({
    scrollX,
    pixelsPerBeat,
    timeSignature,
    leftGutter = this.leftGutter,
    topGutter = this.topGutter,
    rowLines = this.rowLines,
  }: TimeGridViewport) {
    this.scrollX = scrollX
    this.pixelsPerBeat = Math.max(0.0001, pixelsPerBeat)
    this.timeSignature = normalizeTimeSignature(timeSignature)
    this.leftGutter = Math.max(0, leftGutter)
    this.topGutter = Math.max(0, topGutter)
    this.rowLines = rowLines
    this.redraw()
  }

  private redraw() {
    this.clear()
    if (this.gridWidth <= 0 || this.gridHeight <= 0) {
      return
    }

    const measureLength = getMeasureLength(this.timeSignature)
    const contentWidth = Math.max(0, this.gridWidth - this.leftGutter)
    const contentHeight = Math.max(0, this.gridHeight - this.topGutter)
    const visibleBeatEnd = this.scrollX + contentWidth / this.pixelsPerBeat

    const measureStart = Math.floor(this.scrollX / measureLength)
    const measureEnd = Math.ceil(visibleBeatEnd / measureLength)
    for (let measureIndex = measureStart; measureIndex <= measureEnd; measureIndex++) {
      const startBeat = measureIndex * measureLength
      const x = this.leftGutter + (startBeat - this.scrollX) * this.pixelsPerBeat
      const nextX = this.leftGutter + (startBeat + measureLength - this.scrollX) * this.pixelsPerBeat
      const bandWidth = nextX - x
      if (bandWidth <= 0 || nextX < this.leftGutter || x > this.gridWidth) {
        continue
      }

      this.rect(x, this.topGutter, bandWidth, contentHeight)
      this.fill({ color: measureIndex % 2 === 0 ? this.backgroundColor : this.alternateBackgroundColor, alpha: this.measureAlpha })
    }

    const beatStart = Math.floor(this.scrollX)
    const beatEnd = Math.ceil(visibleBeatEnd)
    for (let beat = beatStart; beat <= beatEnd; beat++) {
      const x = this.leftGutter + (beat - this.scrollX) * this.pixelsPerBeat
      const isBar = isMeasureBoundary(beat, measureLength)
      this.moveTo(x, this.topGutter)
        .lineTo(x, this.gridHeight)
        .stroke({ color: isBar ? this.barLineColor : this.beatLineColor, width: isBar ? this.barLineWidth : this.beatLineWidth })
    }

    const rowStartX = this.rowLineStartX ?? this.leftGutter
    for (const y of this.rowLines) {
      if (y <= this.topGutter || y > this.gridHeight) {
        continue
      }

      this.moveTo(rowStartX, y)
        .lineTo(this.gridWidth, y)
        .stroke({ color: this.rowLineColor, width: this.rowLineWidth })
    }
  }
}

function normalizeTimeSignature(timeSignature: TimeSignature): TimeSignature {
  const numerator = Math.max(1, Math.floor(timeSignature[0] || DEFAULT_TIME_SIGNATURE[0]))
  const denominator = Math.max(1, Math.floor(timeSignature[1] || DEFAULT_TIME_SIGNATURE[1]))
  return [numerator, denominator]
}

function getMeasureLength(timeSignature: TimeSignature) {
  return timeSignature[0] * (4 / timeSignature[1])
}

function isMeasureBoundary(beat: number, measureLength: number) {
  return Math.abs(beat / measureLength - Math.round(beat / measureLength)) < 1e-6
}