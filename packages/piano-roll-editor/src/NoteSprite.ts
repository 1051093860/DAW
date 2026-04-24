import { Container, Graphics, type FederatedPointerEvent } from 'pixi.js'
import type { Note, PatternId } from '@daw/project-model'
import { dispatchProjectCommand, type ProjectCommand } from '@daw/store'
import type { NoteInteractionMode } from './PianoRollApp'

interface NoteZoom {
  xZoom: number
  yZoom: number
  scrollX: number
  scrollPitch: number
  keyboardWidth: number
  rulerHeight: number
}

export class NoteSprite extends Container {
  private bg = new Graphics()
  private resizeHandle = new Graphics()
  private zoom: NoteZoom
  private selected = false

  constructor(
    private note: Note,
    private patternId: PatternId,
    zoom: NoteZoom,
    private commitProjectCommand: (command: ProjectCommand) => void = dispatchProjectCommand,
    private getInteractionMode: () => NoteInteractionMode,
    private onMoveStart: (noteId: Note['id'], event: FederatedPointerEvent) => void,
    private onResizeStart: (noteId: Note['id'], event: FederatedPointerEvent) => void
  ) {
    super()
    this.zoom = zoom
    this.addChild(this.bg, this.resizeHandle)
    this.eventMode = 'static'
    this.update(note, zoom)
    this.setupInteraction()
  }

  update(note: Note, zoom: NoteZoom, selected = this.selected) {
    this.note = note
    this.zoom = zoom
    this.selected = selected
    this.draw(zoom)
  }

  setSelected(selected: boolean) {
    if (this.selected === selected) {
      return
    }

    this.selected = selected
    this.draw(this.zoom)
  }

  getNote() {
    return this.note
  }

  private draw({ xZoom, yZoom, scrollX, scrollPitch, keyboardWidth }: NoteZoom) {
    const x = keyboardWidth + (this.note.startBeat - scrollX) * xZoom
    const y = this.zoom.rulerHeight + (127 - this.note.pitch - scrollPitch) * yZoom
    const w = Math.max(this.note.durationBeats * xZoom, 4)
    const h = yZoom - 1

    this.position.set(x, y)

    this.bg.clear()
    this.bg
      .roundRect(0, 0, w, h, 2)
      .fill({ color: velocityColor(this.note.velocity) })
    if (this.selected) {
      this.bg.stroke({ color: 0xffffff, width: 1.25 })
    }

    this.resizeHandle.clear()
    this.resizeHandle
      .rect(w - 6, 0, 6, h)
      .fill({ color: 0xffffff, alpha: this.selected ? 0.55 : 0.3 })
    this.resizeHandle.cursor = 'ew-resize'
  }

  private setupInteraction() {
    this.bg.eventMode = 'static'
    this.bg.cursor = 'move'
    this.bg.on('pointerdown', (e: FederatedPointerEvent) => {
      const mode = this.getInteractionMode()
      if (mode === 'erase') {
        e.stopPropagation()
        return
      }
      this.onMoveStart(this.note.id, e)
    })
    this.bg.on('pointertap', () => {
      if (this.getInteractionMode() !== 'erase') {
        return
      }

      this.commitProjectCommand({
        type: 'delete-note',
        patternId: this.patternId,
        note: this.note,
      })
    })

    this.resizeHandle.eventMode = 'static'
    this.resizeHandle.on('pointerdown', (e: FederatedPointerEvent) => {
      if (this.getInteractionMode() === 'erase') {
        return
      }

      this.onResizeStart(this.note.id, e)
    })
  }
}

function velocityColor(vel: number): number {
  const t = vel / 127
  const r = Math.round(t * 0x88 + (1 - t) * 0x44)
  const g = Math.round(t * 0xaa + (1 - t) * 0x66)
  const b = 0xdd
  return (r << 16) | (g << 8) | b
}

