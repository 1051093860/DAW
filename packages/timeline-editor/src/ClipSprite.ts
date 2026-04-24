import { Container, Graphics, Rectangle, Text, type FederatedPointerEvent } from 'pixi.js'
import type { Clip, TrackId } from '@daw/project-model'

const TRACK_HEIGHT = 80
const RESIZE_HANDLE_WIDTH = 8
const TRACK_HEADER_WIDTH = 120
const CONTENT_TOP = 23

export class ClipSprite extends Container {
  private bg = new Graphics()
  private resizeHandle = new Graphics()
  private labelText = new Text({ style: { fontSize: 11, fill: 0xeeeeee } })
  private clipLabel = ''
  private trackIndex = 0
  private zoom = 40
  private scrollX = 0
  private scrollY = 0
  private selected = false

  constructor(
    private clip: Clip,
    private trackId: TrackId,
    label: string,
    private color: number,
    trackIndex: number,
    zoom: number,
    scrollX: number,
    scrollY: number,
    private onMoveStart: (clipId: Clip['id'], event: FederatedPointerEvent) => void,
    private onResizeStart: (clipId: Clip['id'], event: FederatedPointerEvent) => void,
    private onOpenEntry: (clipId: Clip['id']) => void
  ) {
    super()
    this.clipLabel = label
    this.addChild(this.bg, this.resizeHandle, this.labelText)
    this.eventMode = 'static'
    this.cursor = 'pointer'
    this.labelText.eventMode = 'none'
    this.update(clip, trackIndex, zoom, scrollX, scrollY)
    this.setupInteraction()
  }

  update(clip: Clip, trackIndex: number, zoom: number, scrollX: number, scrollY: number, selected = this.selected, label = this.clipLabel, color = this.color) {
    this.clip = clip
    this.clipLabel = label
    this.color = color
    this.trackIndex = trackIndex
    this.zoom = zoom
    this.scrollX = scrollX
    this.scrollY = scrollY
    this.selected = selected
    this.draw(clip.startBeat, clip.durationBeats)
  }

  setSelected(selected: boolean) {
    if (this.selected === selected) {
      return
    }

    this.selected = selected
    this.draw(this.clip.startBeat, this.clip.durationBeats)
  }

  getClip() {
    return this.clip
  }

  getTrackId() {
    return this.trackId
  }

  private draw(startBeat: number, durationBeats: number) {
    const x = TRACK_HEADER_WIDTH + (startBeat - this.scrollX) * this.zoom
    const w = durationBeats * this.zoom
    const y = CONTENT_TOP + this.trackIndex * TRACK_HEIGHT - this.scrollY + 2
    const h = TRACK_HEIGHT - 4
    const width = Math.max(w, 2)

    this.position.set(x, y)
    this.bg.clear()
    this.bg
      .roundRect(0, 0, width, h, 4)
      .fill({ color: this.color, alpha: this.clip.isMuted ? 0.4 : 1 })
    if (this.selected) {
      this.bg.stroke({ color: 0xffffff, width: 1.4 })
    }
    this.bg.hitArea = new Rectangle(0, 0, width, h)

    this.resizeHandle.clear()
    this.resizeHandle
      .roundRect(Math.max(width - RESIZE_HANDLE_WIDTH, 0), 0, RESIZE_HANDLE_WIDTH, h, 2)
      .fill({ color: 0xffffff, alpha: this.selected ? 0.48 : 0.24 })
    this.resizeHandle.hitArea = new Rectangle(
      Math.max(width - RESIZE_HANDLE_WIDTH, 0),
      0,
      RESIZE_HANDLE_WIDTH,
      h
    )

    this.labelText.text = this.clipLabel
    this.labelText.x = 4
    this.labelText.y = 4
  }

  private setupInteraction() {
    this.bg.eventMode = 'static'
    this.resizeHandle.eventMode = 'static'
    this.bg.cursor = 'pointer'
    this.resizeHandle.cursor = 'ew-resize'

    this.bg.on('pointerdown', (e: FederatedPointerEvent) => {
      this.onMoveStart(this.clip.id, e)
    })

    this.resizeHandle.on('pointerdown', (e: FederatedPointerEvent) => {
      e.stopPropagation()
      this.onResizeStart(this.clip.id, e)
    })

    this.bg.on('pointertap', (e: FederatedPointerEvent) => {
      if (e.detail >= 2) {
        this.onOpenEntry(this.clip.id)
      }
    })
  }
}
