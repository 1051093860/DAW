import { Application, Container, Graphics, type FederatedPointerEvent } from 'pixi.js'
import { HitSurface, PianoKeyboard, Playhead, Ruler, Scrollbar, ScrollbarCorner, SelectionOverlay, TimeGrid, ViewportMask } from '@daw/pixi-ui'
import { type ProjectCommand, dispatchProjectCommand, useTransportStore, useUIStore, useProjectStore } from '@daw/store'
import { ops, type Pattern, type Note, type PatternId } from '@daw/project-model'
import { NoteSprite } from './NoteSprite'
import { newId } from '@daw/shared-types'

export const PIANO_MIN_X_ZOOM = 10
export const PIANO_MAX_X_ZOOM = 400
export const PIANO_MIN_Y_ZOOM = 8
export const PIANO_MAX_Y_ZOOM = 28
export const PIANO_TOTAL_PITCHES = 128
export const PIANO_KEYBOARD_WIDTH = 84

const KEY_HEIGHT = 12
const KEYBOARD_WIDTH = PIANO_KEYBOARD_WIDTH
const RULER_HEIGHT = 22
const SCROLLBAR_SIZE = 8
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

export type PianoRollTool = 'select' | 'pencil' | 'erase'
export type NoteInteractionMode = 'select' | 'erase'
export type PitchNameProvider = (pitch: number) => string

interface NoteZoom {
  xZoom: number
  yZoom: number
  scrollX: number
  scrollPitch: number
  keyboardWidth: number
  rulerHeight: number
}

type SelectionMode = 'window' | 'crossing'
type SelectionModifierMode = 'replace' | 'add' | 'toggle'

interface NoteRect {
  x: number
  y: number
  width: number
  height: number
}

export class PianoRollApp {
  private pixi!: Application
  private initialized = false
  private destroyed = false
  private layers = {
    keyboard: new PianoKeyboard({ width: KEYBOARD_WIDTH, topGutter: RULER_HEIGHT, totalPitches: PIANO_TOTAL_PITCHES, getPitchLabel: (pitch: number) => this.pitchNameProvider(pitch) }),
    grid: new TimeGrid({ rowLineStartX: KEYBOARD_WIDTH }),
    interaction: new HitSurface(),
    notes: new Container(),
    playhead: new Playhead(),
    overlay: new Container(),
    ruler: new Container(),
    scrollbars: new Container(),
  }
  private contentMask = new ViewportMask()
  private rulerMask = new ViewportMask()
  private rulerCorner = new Graphics()
  private pencilPreview = new Graphics()
  private selectionOverlay = new SelectionOverlay()
  private noteSprites = new Map<string, NoteSprite>()
  private noteLookup = new Map<string, Note>()
  private selectedNoteIds = new Set<string>()
  private horizontalRuler = new Ruler()
  private horizontalScrollbar = new Scrollbar({
    orientation: 'horizontal',
    onChange: (value) => this.setScrollX(value),
    getGlobalPointFromClient: (clientX, clientY) => this.getCanvasPointFromClient(clientX, clientY),
  })
  private verticalScrollbar = new Scrollbar({
    orientation: 'vertical',
    onChange: (value) => this.setScrollPitch(value),
    getGlobalPointFromClient: (clientX, clientY) => this.getCanvasPointFromClient(clientX, clientY),
  })
  private scrollbarCorner = new ScrollbarCorner({
    getGlobalPointFromClient: (clientX, clientY) => this.getCanvasPointFromClient(clientX, clientY),
    onDrag: (deltaX, deltaY) => {
      this.setScrollX(this.scrollX + deltaX / Math.max(this.xZoom, 1))
      this.setScrollPitch(this.scrollPitch + Math.round(deltaY / Math.max(this.yZoom, 1)))
    },
  })
  private xZoom = useUIStore.getState().pianoRollZoom
  private yZoom = useUIStore.getState().pianoRollZoomY || KEY_HEIGHT
  private scrollX = useUIStore.getState().pianoRollScrollX
  private scrollPitch = useUIStore.getState().pianoRollScrollPitch
  private patternBeatLength = 16
  private timeSignature: [number, number] = useProjectStore.getState().project.timeSignature
  private tool: PianoRollTool = 'pencil'
  private transientTool: PianoRollTool | null = null
  private isControlPressed = false
  private isAltPressed = false
  private snapDiv = 0.25
  private readonly handleContextMenu = (e: MouseEvent) => {
    e.preventDefault()
  }
  private readonly handleWheel = (e: WheelEvent) => {
    const controlPressed = e.getModifierState('Control') || e.ctrlKey || this.isControlPressed
    const altPressed = e.getModifierState('Alt') || e.altKey || this.isAltPressed

    if (controlPressed && altPressed) {
      const factor = e.deltaY > 0 ? 0.9 : 1.12
      this.setZoomY(this.yZoom * factor)
      e.preventDefault()
      return
    }

    if (controlPressed) {
      const factor = e.deltaY > 0 ? 0.85 : 1.18
      this.setZoomX(this.xZoom * factor)
      e.preventDefault()
      return
    }

    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      this.setScrollX(this.scrollX + (e.deltaX || e.deltaY) / this.xZoom)
      e.preventDefault()
      return
    }

    this.setScrollPitch(this.scrollPitch + Math.round(e.deltaY / 24))
    e.preventDefault()
  }

  private readonly handleKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) {
      return
    }

    const target = e.target as HTMLElement | null
    const isEditable = target instanceof HTMLInputElement || target instanceof HTMLSelectElement
    if (isEditable) {
      return
    }

    if (e.key === 'Control') {
      this.isControlPressed = true
      this.syncTransientTool()
      return
    }

    if (e.key === 'Alt') {
      this.isAltPressed = true
      this.syncTransientTool()
      return
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.deleteSelectedNotes()) {
        e.preventDefault()
      }
      return
    }

    switch (e.key.toLowerCase()) {
      case 'v':
        this.setTool('select')
        break
      case 'b':
      case 'p':
        this.setTool('pencil')
        break
      case 'e':
        this.setTool('erase')
        break
      case 'q':
        this.quantizeToGrid()
        break
      default:
        return
    }

    e.preventDefault()
  }

  private readonly handleKeyUp = (e: KeyboardEvent) => {
    if (e.key === 'Control') {
      this.isControlPressed = false
      this.syncTransientTool()
      return
    }

    if (e.key === 'Alt') {
      this.isAltPressed = false
      this.syncTransientTool()
    }
  }

  private readonly resetModifiers = () => {
    this.isControlPressed = false
    this.isAltPressed = false
    this.syncTransientTool()
  }

  constructor(
    private canvas: HTMLCanvasElement,
    private patternId: PatternId,
    private commitProjectCommand: (command: ProjectCommand) => void = dispatchProjectCommand,
    private pitchNameProvider: PitchNameProvider = defaultPitchName
  ) {}

  async init() {
    this.destroyed = false
    this.initialized = false
    this.pixi = new Application()
    await this.pixi.init({
      canvas: this.canvas,
      resolution: window.devicePixelRatio,
      autoDensity: true,
      antialias: true,
      background: '#1a1a1a',
      resizeTo: this.canvas.parentElement!,
    })

    if (this.destroyed) {
      this.pixi.destroy({ removeView: true })
      return
    }

    this.layers.overlay.addChild(this.pencilPreview, this.selectionOverlay)
    this.layers.ruler.addChild(this.rulerCorner, this.horizontalRuler)
    this.layers.scrollbars.addChild(this.horizontalScrollbar, this.verticalScrollbar, this.scrollbarCorner)
    this.layers.grid.mask = this.contentMask
    this.layers.interaction.mask = this.contentMask
    this.layers.notes.mask = this.contentMask
    this.layers.playhead.mask = this.contentMask
    this.layers.overlay.mask = this.contentMask
    this.layers.ruler.mask = this.rulerMask
    this.pixi.stage.addChild(
      this.layers.grid,
      this.layers.interaction,
      this.layers.notes,
      this.layers.playhead,
      this.layers.overlay,
      this.layers.ruler,
      this.layers.scrollbars,
      this.layers.keyboard,
      this.contentMask,
      this.rulerMask
    )

    this.initialized = true
    this.scrollX = this.clampScrollX(this.scrollX)
    this.scrollPitch = this.clampScrollPitch(this.scrollPitch)
    this.setupInteraction()
    this.pixi.ticker.add(() => this.onTick())

    this.drawKeyboard()
    this.drawGrid()
    this.syncMasks()
    this.drawRulerCorner()
    this.syncRuler()
    this.syncScrollbars()
    this.updateCursor()
    this.syncCurrentPattern()
  }

  start() {}

  destroy() {
    this.destroyed = true
    this.canvas.removeEventListener('wheel', this.handleWheel)
    this.canvas.removeEventListener('contextmenu', this.handleContextMenu)
    window.removeEventListener('keydown', this.handleKeyDown)
    window.removeEventListener('keyup', this.handleKeyUp)
    window.removeEventListener('blur', this.resetModifiers)
    if (!this.initialized) {
      return
    }

    this.initialized = false
    this.pixi.ticker.stop()
    this.pixi.destroy({ removeView: true })
  }

  setTool(tool: PianoRollTool) {
    this.tool = tool
    this.updateCursor()
  }

  getTool() {
    return this.transientTool ?? this.tool
  }

  setSnapDivision(snapDivision: number) {
    this.snapDiv = snapDivision
  }

  setZoomX(zoom: number) {
    const nextZoom = clamp(zoom, PIANO_MIN_X_ZOOM, PIANO_MAX_X_ZOOM)
    if (nextZoom === this.xZoom) {
      return
    }

    this.xZoom = nextZoom
    this.scrollX = this.clampScrollX(this.scrollX)
    useUIStore.getState().set({
      pianoRollZoom: nextZoom,
      pianoRollScrollX: this.scrollX,
    })
    this.redrawViewport()
  }

  setZoomY(zoom: number) {
    const nextZoom = clamp(zoom, PIANO_MIN_Y_ZOOM, PIANO_MAX_Y_ZOOM)
    if (nextZoom === this.yZoom) {
      return
    }

    const centerPitch = this.scrollPitch + this.getVisiblePitchCount() / 2
    this.yZoom = nextZoom
    this.scrollPitch = this.clampScrollPitch(centerPitch - this.getVisiblePitchCount() / 2)
    useUIStore.getState().set({
      pianoRollZoomY: nextZoom,
      pianoRollScrollPitch: this.scrollPitch,
    })
    this.redrawViewport()
  }

  setScrollX(scrollX: number) {
    const nextScrollX = this.clampScrollX(scrollX)
    if (nextScrollX === this.scrollX) {
      return
    }

    this.scrollX = nextScrollX
    useUIStore.getState().set({ pianoRollScrollX: nextScrollX })
    this.redrawViewport()
  }

  setScrollPitch(scrollPitch: number) {
    const nextScrollPitch = this.clampScrollPitch(scrollPitch)
    if (nextScrollPitch === this.scrollPitch) {
      return
    }

    this.scrollPitch = nextScrollPitch
    useUIStore.getState().set({ pianoRollScrollPitch: nextScrollPitch })
    this.redrawViewport()
  }

  refreshViewport() {
    if (!this.initialized) {
      return
    }

    const nextScrollX = this.clampScrollX(this.scrollX)
    const nextScrollPitch = this.clampScrollPitch(this.scrollPitch)
    if (nextScrollX !== this.scrollX || nextScrollPitch !== this.scrollPitch) {
      this.scrollX = nextScrollX
      this.scrollPitch = nextScrollPitch
      useUIStore.getState().set({
        pianoRollScrollX: nextScrollX,
        pianoRollScrollPitch: nextScrollPitch,
      })
    }

    this.redrawViewport()
  }

  quantizeToGrid() {
    const pattern = useProjectStore.getState().project.patterns.find((p) => p.id === this.patternId)
    if (!pattern) {
      return
    }

    for (const note of pattern.notes) {
      const quantizedStart = this.snap(note.startBeat)
      if (quantizedStart === note.startBeat) {
        continue
      }

      this.commitProjectCommand({
        type: 'move-note',
        patternId: this.patternId,
        noteId: note.id,
        startBeat: quantizedStart,
        pitch: note.pitch,
        previousStartBeat: note.startBeat,
        previousPitch: note.pitch,
      })
    }
  }

  syncPattern(pattern: Pattern) {
    this.timeSignature = useProjectStore.getState().project.timeSignature
    this.patternBeatLength = getPatternBeatLength(pattern)
    this.scrollX = this.clampScrollX(this.scrollX)
    this.scrollPitch = this.clampScrollPitch(this.scrollPitch)
    this.noteLookup = new Map(pattern.notes.map((note) => [note.id, note]))

    const seen = new Set<string>()
    pattern.notes.forEach((note) => {
      seen.add(note.id)
      if (!this.noteSprites.has(note.id)) {
        const sprite = new NoteSprite(
          note,
          this.patternId,
          this.getZoom(),
          this.commitProjectCommand,
          () => this.getNoteInteractionMode(),
          (selectedNoteId, event) => this.handleNoteMoveStart(selectedNoteId, event),
          (selectedNoteId, event) => this.handleNoteResizeStart(selectedNoteId, event)
        )
        this.noteSprites.set(note.id, sprite)
        this.layers.notes.addChild(sprite)
      } else {
        this.noteSprites.get(note.id)!.update(note, this.getZoom(), this.selectedNoteIds.has(note.id))
      }
    })

    for (const [id, sprite] of this.noteSprites) {
      if (!seen.has(id)) {
        sprite.destroy()
        this.noteSprites.delete(id)
        this.selectedNoteIds.delete(id)
      }
    }

    this.syncScrollbars()
  }

  private onTick() {
    if (!this.initialized) {
      return
    }

    const beat = useTransportStore.getState().playheadBeat
    this.layers.playhead.setBeat(beat)
  }

  private getZoom(): NoteZoom {
    return {
      xZoom: this.xZoom,
      yZoom: this.yZoom,
      scrollX: this.scrollX,
      scrollPitch: this.scrollPitch,
      keyboardWidth: KEYBOARD_WIDTH,
      rulerHeight: RULER_HEIGHT,
    }
  }

  private drawKeyboard() {
    if (!this.initialized) {
      return
    }

    this.layers.keyboard.setLayout(KEYBOARD_WIDTH, this.pixi.screen.height, RULER_HEIGHT)
    this.layers.keyboard.setViewport(this.scrollPitch, this.yZoom)
  }

  private drawGrid() {
    if (!this.initialized) {
      return
    }

    const rowLines: number[] = []
    for (let pitch = 0; pitch < PIANO_TOTAL_PITCHES; pitch++) {
      const y = RULER_HEIGHT + (PIANO_TOTAL_PITCHES - 1 - pitch - this.scrollPitch) * this.yZoom
      if (y < RULER_HEIGHT || y > this.pixi.screen.height) {
        continue
      }

      if (pitch % 12 === 0) {
        rowLines.push(y)
      }
    }

    this.layers.grid.setLayout(this.pixi.screen.width, this.pixi.screen.height)
    this.layers.grid.setViewport({
      scrollX: this.scrollX,
      pixelsPerBeat: this.xZoom,
      timeSignature: this.timeSignature,
      leftGutter: KEYBOARD_WIDTH,
      topGutter: RULER_HEIGHT,
      rowLines,
    })
  }

  private syncInteractionLayer() {
    if (!this.initialized) {
      return
    }

    const layer = this.layers.interaction
    const width = Math.max(0, this.pixi.screen.width - KEYBOARD_WIDTH - SCROLLBAR_SIZE)
    const height = Math.max(0, this.pixi.screen.height - RULER_HEIGHT - SCROLLBAR_SIZE)
    layer.setLayout(KEYBOARD_WIDTH, RULER_HEIGHT, width, height)
    layer.setCursor(this.getTool() === 'pencil' ? 'crosshair' : this.getTool() === 'erase' ? 'not-allowed' : 'default')
  }

  private setupInteraction() {
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false })
    this.canvas.addEventListener('contextmenu', this.handleContextMenu)
    window.addEventListener('keydown', this.handleKeyDown)
    window.addEventListener('keyup', this.handleKeyUp)
    window.addEventListener('blur', this.resetModifiers)

    const interactionLayer = this.layers.interaction
    interactionLayer.on('pointerdown', (e: FederatedPointerEvent) => {
      if (this.getTool() === 'select') {
        if (e.button === 0) {
          this.startSelectionMarquee(e, 'window')
        } else if (e.button === 2) {
          this.startSelectionMarquee(e, 'crossing')
        }
        return
      }

      if (this.getTool() !== 'pencil') {
        return
      }

      const startPoint = this.getCanvasPointFromPointer(e)
      const startBeat = this.snap(this.xToBeat(startPoint.x))
      const startPitch = this.yToPitch(startPoint.y)
      if (startPitch < 0 || startPitch >= PIANO_TOTAL_PITCHES) {
        return
      }

      let latestBeat = startBeat + this.snapDiv
      let latestPitch = startPitch
      const drawPreview = () => {
        const noteStart = Math.min(startBeat, latestBeat)
        const noteEnd = Math.max(startBeat + this.snapDiv, latestBeat)
        const durationBeats = Math.max(this.snapDiv, noteEnd - noteStart)
        const x = KEYBOARD_WIDTH + (noteStart - this.scrollX) * this.xZoom
        const y = RULER_HEIGHT + (PIANO_TOTAL_PITCHES - 1 - latestPitch - this.scrollPitch) * this.yZoom
        const width = Math.max(durationBeats * this.xZoom, 4)
        const height = this.yZoom - 1

        this.pencilPreview.clear()
        this.pencilPreview.roundRect(x, y, width, height, 2)
        this.pencilPreview.fill({ color: 0x8ab4ff, alpha: 0.45 })
        this.pencilPreview.stroke({ color: 0xb8d0ff, width: 1 })
      }

      drawPreview()

      const onMove = (moveEvent: PointerEvent) => {
        const point = this.getCanvasPointFromClient(moveEvent.clientX, moveEvent.clientY)
        latestBeat = this.snap(this.xToBeat(point.x))
        drawPreview()
      }

      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        this.pencilPreview.clear()

        const noteStart = Math.min(startBeat, latestBeat)
        const noteEnd = Math.max(startBeat + this.snapDiv, latestBeat)
        const durationBeats = Math.max(this.snapDiv, noteEnd - noteStart)

        const note: Note = {
          id: newId(),
          startBeat: noteStart,
          durationBeats,
          pitch: latestPitch,
          velocity: 100,
        }

        this.commitProjectCommand({
          type: 'add-note',
          patternId: this.patternId,
          note,
        })
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp, { once: true })
    })
  }

  private getNoteInteractionMode(): NoteInteractionMode {
    return this.getTool() === 'erase' ? 'erase' : 'select'
  }

  private startSelectionMarquee(event: FederatedPointerEvent, mode: SelectionMode) {
    event.stopPropagation()
    const start = this.clampContentPoint(this.getCanvasPointFromPointer(event))
    const modifierMode = this.getSelectionModifierMode(event)
    const baseSelection = modifierMode === 'replace' ? new Set<string>() : new Set(this.selectedNoteIds)
    let current = start
    let dragging = false

    const updateSelection = () => {
      const rect = normalizeRect(start, current)
      dragging = rect.width > 2 || rect.height > 2
      this.drawSelectionPreview(rect, mode, dragging)
      if (!dragging) {
        this.setSelectedNotes(baseSelection)
        return
      }

      const hitSelection = this.getSelectionFromRect(rect, mode)
      this.setSelectedNotes(this.applySelectionModifier(baseSelection, hitSelection, modifierMode))
    }

    const onMove = (moveEvent: PointerEvent) => {
      current = this.clampContentPoint(this.getCanvasPoint(moveEvent))
      updateSelection()
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      if (!dragging) {
        if (modifierMode === 'replace') {
          this.setSelectedNotes(new Set())
        } else {
          this.setSelectedNotes(baseSelection)
        }
      }
      this.selectionOverlay.clearMarquee()
    }

    updateSelection()
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }

  private redrawViewport() {
    if (!this.initialized) {
      return
    }

    this.drawGrid()
    this.drawKeyboard()
    this.syncMasks()
    this.drawRulerCorner()
    this.syncRuler()
    this.syncInteractionLayer()
    this.syncScrollbars()
    this.syncCurrentPattern()
  }

  private handleNoteMoveStart(noteId: Note['id'], event: FederatedPointerEvent) {
    if (this.getNoteInteractionMode() !== 'select') {
      return
    }

    event.stopPropagation()
    if (event.shiftKey) {
      this.setSelectedNotes(this.toggleSelections(this.selectedNoteIds, new Set([noteId])))
      return
    }

    const additiveSelection = this.isAdditiveSelectionEvent(event)
    const selectedIds = this.selectedNoteIds.has(noteId)
      ? new Set(this.selectedNoteIds)
      : additiveSelection
        ? this.mergeSelections(this.selectedNoteIds, new Set([noteId]))
        : new Set([noteId])
    this.setSelectedNotes(selectedIds)

    const originals = Array.from(selectedIds)
      .map((id) => this.noteLookup.get(id))
      .filter((note): note is Note => Boolean(note))
    const primaryNote = this.noteLookup.get(noteId)
    if (!primaryNote || originals.length === 0) {
      return
    }

    const copyOnDrag = additiveSelection
  const useGhostPreview = copyOnDrag || originals.length > 1
    const dragStartPoint = this.getCanvasPointFromPointer(event)
    const minBeat = Math.min(...originals.map((note) => note.startBeat))
    const minPitch = Math.min(...originals.map((note) => note.pitch))
    const maxPitch = Math.max(...originals.map((note) => note.pitch))
    let beatDelta = 0
    let pitchDelta = 0

    const onMove = (moveEvent: PointerEvent) => {
      const nextPoint = this.getCanvasPoint(moveEvent)
      const dx = nextPoint.x - dragStartPoint.x
      const dy = nextPoint.y - dragStartPoint.y
      beatDelta = this.snap(primaryNote.startBeat + dx / this.xZoom) - primaryNote.startBeat
      beatDelta = Math.max(beatDelta, -minBeat)
      pitchDelta = -Math.round(dy / this.yZoom)
      pitchDelta = clamp(pitchDelta, -minPitch, PIANO_TOTAL_PITCHES - 1 - maxPitch)

      if (useGhostPreview) {
        this.drawDragGhostPreview(
          originals.map((note) => ({
            ...note,
            startBeat: note.startBeat + beatDelta,
            pitch: note.pitch + pitchDelta,
          }))
        )
        return
      }

      for (const note of originals) {
        this.noteSprites.get(note.id)?.update(
          {
            ...note,
            startBeat: note.startBeat + beatDelta,
            pitch: note.pitch + pitchDelta,
          },
          this.getZoom(),
          true
        )
      }
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      this.selectionOverlay.clearGhosts()

      if (beatDelta === 0 && pitchDelta === 0) {
        this.syncCurrentPattern()
        return
      }

      const store = useProjectStore.getState()
      const movedNotes = originals.map((note) => ({
        ...note,
        id: copyOnDrag ? newId<Note['id']>() : note.id,
        startBeat: note.startBeat + beatDelta,
        pitch: note.pitch + pitchDelta,
      }))
      store.dispatch({
        op: (draft) => {
          if (copyOnDrag) {
            for (const note of movedNotes) {
              ops.addNote(this.patternId, note)(draft)
            }
            return
          }

          for (const note of originals) {
            ops.updateNote(this.patternId, note.id, {
              startBeat: note.startBeat + beatDelta,
              pitch: note.pitch + pitchDelta,
            })(draft)
          }
        },
        inverse: (draft) => {
          if (copyOnDrag) {
            for (const note of movedNotes) {
              ops.removeNote(this.patternId, note.id)(draft)
            }
            return
          }

          for (const note of originals) {
            ops.updateNote(this.patternId, note.id, {
              startBeat: note.startBeat,
              pitch: note.pitch,
            })(draft)
          }
        },
        desc: copyOnDrag ? (originals.length > 1 ? 'Duplicate Notes' : 'Duplicate Note') : originals.length > 1 ? 'Move Notes' : 'Move Note',
      })
      if (copyOnDrag) {
        this.setSelectedNotes(new Set(movedNotes.map((note) => note.id)))
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }

  private handleNoteResizeStart(noteId: Note['id'], event: FederatedPointerEvent) {
    if (this.getNoteInteractionMode() !== 'select') {
      return
    }

    event.stopPropagation()
    const selectedIds = this.selectedNoteIds.has(noteId) ? new Set(this.selectedNoteIds) : new Set([noteId])
    this.setSelectedNotes(selectedIds)
    const originals = Array.from(selectedIds)
      .map((id) => this.noteLookup.get(id))
      .filter((note): note is Note => Boolean(note))
    const note = this.noteLookup.get(noteId)
    if (!note || originals.length === 0) {
      return
    }

    const dragStartPoint = this.getCanvasPointFromPointer(event)
    const snapDivision = Math.max(this.snapDiv / 2, 0.125)
    const maxShrink = Math.min(...originals.map((candidate) => candidate.durationBeats - 0.125))
    const useGhostPreview = originals.length > 1
    let durationDelta = 0

    const onMove = (moveEvent: PointerEvent) => {
      const nextPoint = this.getCanvasPoint(moveEvent)
      const dx = nextPoint.x - dragStartPoint.x
      durationDelta = snapValue(dx / this.xZoom, snapDivision)
      durationDelta = Math.max(durationDelta, -maxShrink)

      if (useGhostPreview) {
        this.drawDragGhostPreview(
          originals.map((originalNote) => ({
            ...originalNote,
            durationBeats: Math.max(0.125, originalNote.durationBeats + durationDelta),
          }))
        )
        return
      }

      for (const originalNote of originals) {
        this.noteSprites.get(originalNote.id)?.update(
          {
            ...originalNote,
            durationBeats: Math.max(0.125, originalNote.durationBeats + durationDelta),
          },
          this.getZoom(),
          true
        )
      }
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      this.selectionOverlay.clearGhosts()

      if (durationDelta === 0) {
        this.syncCurrentPattern()
        return
      }

      const store = useProjectStore.getState()
      store.dispatch({
        op: (draft) => {
          for (const originalNote of originals) {
            ops.updateNote(this.patternId, originalNote.id, {
              durationBeats: Math.max(0.125, originalNote.durationBeats + durationDelta),
            })(draft)
          }
        },
        inverse: (draft) => {
          for (const originalNote of originals) {
            ops.updateNote(this.patternId, originalNote.id, {
              durationBeats: originalNote.durationBeats,
            })(draft)
          }
        },
        desc: originals.length > 1 ? 'Resize Notes' : 'Resize Note',
      })
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }

  private drawSelectionPreview(rect: NoteRect, mode: SelectionMode, visible: boolean) {
    this.selectionOverlay.clearMarquee()
    if (!visible) {
      return
    }

    this.selectionOverlay.drawMarquee(rect, mode)
  }

  private getSelectionFromRect(rect: NoteRect, mode: SelectionMode) {
    const selectedIds = new Set<string>()
    for (const note of this.noteLookup.values()) {
      const noteRect = this.getNoteRect(note)
      const matches = mode === 'crossing' ? rectsIntersect(rect, noteRect) : rectContains(rect, noteRect)
      if (matches) {
        selectedIds.add(note.id)
      }
    }

    return selectedIds
  }

  private getNoteRect(note: Note): NoteRect {
    return {
      x: KEYBOARD_WIDTH + (note.startBeat - this.scrollX) * this.xZoom,
      y: RULER_HEIGHT + (PIANO_TOTAL_PITCHES - 1 - note.pitch - this.scrollPitch) * this.yZoom,
      width: Math.max(note.durationBeats * this.xZoom, 4),
      height: this.yZoom - 1,
    }
  }

  private setSelectedNotes(selectedIds: Set<string>) {
    this.selectedNoteIds = selectedIds
    for (const [id, sprite] of this.noteSprites) {
      sprite.setSelected(this.selectedNoteIds.has(id))
    }
  }

  private mergeSelections(baseSelection: Set<string>, nextSelection: Set<string>) {
    return new Set([...baseSelection, ...nextSelection])
  }

  private toggleSelections(baseSelection: Set<string>, nextSelection: Set<string>) {
    const merged = new Set(baseSelection)
    for (const id of nextSelection) {
      if (merged.has(id)) {
        merged.delete(id)
      } else {
        merged.add(id)
      }
    }

    return merged
  }

  private applySelectionModifier(baseSelection: Set<string>, nextSelection: Set<string>, mode: SelectionModifierMode) {
    if (mode === 'add') {
      return this.mergeSelections(baseSelection, nextSelection)
    }

    if (mode === 'toggle') {
      return this.toggleSelections(baseSelection, nextSelection)
    }

    return nextSelection
  }

  private getSelectionModifierMode(event: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) {
    if (event.shiftKey) {
      return 'toggle' satisfies SelectionModifierMode
    }

    if (this.isAdditiveSelectionEvent(event)) {
      return 'add' satisfies SelectionModifierMode
    }

    return 'replace' satisfies SelectionModifierMode
  }

  private isAdditiveSelectionEvent(event: { ctrlKey?: boolean; metaKey?: boolean }) {
    return Boolean(event.ctrlKey || event.metaKey || this.isControlPressed)
  }

  private drawDragGhostPreview(notes: Note[]) {
    this.selectionOverlay.drawGhostRects(notes.map((note) => this.getNoteRect(note)))
  }

  private deleteSelectedNotes() {
    const selectedNotes = Array.from(this.selectedNoteIds)
      .map((id) => this.noteLookup.get(id))
      .filter((note): note is Note => Boolean(note))
    if (selectedNotes.length === 0) {
      return false
    }

    const store = useProjectStore.getState()
    store.dispatch({
      op: (draft) => {
        for (const note of selectedNotes) {
          ops.removeNote(this.patternId, note.id)(draft)
        }
      },
      inverse: (draft) => {
        for (const note of selectedNotes) {
          ops.addNote(this.patternId, note)(draft)
        }
      },
      desc: selectedNotes.length > 1 ? 'Delete Notes' : 'Delete Note',
    })
    this.setSelectedNotes(new Set())
    return true
  }

  private updateCursor() {
    const tool = this.getTool()
    this.canvas.style.cursor = tool === 'pencil' ? 'crosshair' : tool === 'erase' ? 'not-allowed' : 'default'
    if (this.initialized) {
      this.syncInteractionLayer()
    }
  }

  private syncCurrentPattern() {
    this.timeSignature = useProjectStore.getState().project.timeSignature
    const pattern = useProjectStore.getState().project.patterns.find((p) => p.id === this.patternId)
    if (pattern) {
      this.syncPattern(pattern)
      return
    }

    this.patternBeatLength = 16
    this.syncScrollbars()
  }

  private xToBeat(globalX: number): number {
    return this.scrollX + (globalX - KEYBOARD_WIDTH) / this.xZoom
  }

  private yToPitch(globalY: number): number {
    return Math.floor(PIANO_TOTAL_PITCHES - 1 - this.scrollPitch - (globalY - RULER_HEIGHT) / this.yZoom)
  }

  private snap(beat: number): number {
    return Math.round(beat / this.snapDiv) * this.snapDiv
  }

  private getCanvasPointFromPointer(event: { client?: { x: number; y: number } }) {
    if (event.client) {
      return this.getCanvasPointFromClient(event.client.x, event.client.y)
    }

    return { x: 0, y: 0 }
  }

  private getCanvasPoint(event: { client?: { x: number; y: number }; clientX?: number; clientY?: number }) {
    if (event.client) {
      return this.getCanvasPointFromClient(event.client.x, event.client.y)
    }

    if (typeof event.clientX === 'number' && typeof event.clientY === 'number') {
      return this.getCanvasPointFromClient(event.clientX, event.clientY)
    }

    return { x: 0, y: 0 }
  }

  private getCanvasPointFromClient(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect()
    const width = rect.width || 1
    const height = rect.height || 1
    const scaleX = this.pixi.screen.width / width
    const scaleY = this.pixi.screen.height / height

    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
    }
  }

  private clampContentPoint(point: { x: number; y: number }) {
    return {
      x: clamp(point.x, KEYBOARD_WIDTH, this.pixi.screen.width),
      y: clamp(point.y, RULER_HEIGHT, this.pixi.screen.height),
    }
  }

  private getViewportHeight() {
    if (this.initialized) {
      return this.pixi.screen.height
    }

    return this.canvas.clientHeight || this.canvas.parentElement?.clientHeight || 0
  }

  private getVisiblePitchCount() {
    return Math.max(0, (this.getViewportHeight() - RULER_HEIGHT - SCROLLBAR_SIZE) / Math.max(this.yZoom, 1))
  }

  private getViewportWidth() {
    if (this.initialized) {
      return this.pixi.screen.width
    }

    return this.canvas.clientWidth || this.canvas.parentElement?.clientWidth || 0
  }

  private getVisibleBeatCount() {
    return Math.max(0, (this.getViewportWidth() - KEYBOARD_WIDTH - SCROLLBAR_SIZE) / Math.max(this.xZoom, 1))
  }

  private clampScrollX(scrollX: number) {
    return clamp(scrollX, 0, Math.max(0, this.patternBeatLength - this.getVisibleBeatCount()))
  }

  private clampScrollPitch(scrollPitch: number) {
    const maxScrollPitch = Math.max(0, PIANO_TOTAL_PITCHES - this.getVisiblePitchCount())
    return clamp(scrollPitch, 0, maxScrollPitch)
  }

  private syncTransientTool() {
    const nextTransientTool = this.isControlPressed && !this.isAltPressed ? 'select' : this.isAltPressed && !this.isControlPressed ? 'erase' : null
    if (nextTransientTool === this.transientTool) {
      return
    }

    this.transientTool = nextTransientTool
    this.updateCursor()
  }

  private syncScrollbars() {
    if (!this.initialized) {
      return
    }

    const horizontalLength = Math.max(0, this.pixi.screen.width - KEYBOARD_WIDTH - SCROLLBAR_SIZE)
    const verticalLength = Math.max(0, this.pixi.screen.height - RULER_HEIGHT - SCROLLBAR_SIZE)

    this.horizontalScrollbar.setLayout(KEYBOARD_WIDTH, this.pixi.screen.height - SCROLLBAR_SIZE, horizontalLength, SCROLLBAR_SIZE)
    this.horizontalScrollbar.setMetrics(this.patternBeatLength, this.getVisibleBeatCount(), this.scrollX)

    this.verticalScrollbar.setLayout(this.pixi.screen.width - SCROLLBAR_SIZE, RULER_HEIGHT, verticalLength, SCROLLBAR_SIZE)
    this.verticalScrollbar.setMetrics(PIANO_TOTAL_PITCHES, this.getVisiblePitchCount(), this.scrollPitch)
    this.scrollbarCorner.setLayout(this.pixi.screen.width - SCROLLBAR_SIZE, this.pixi.screen.height - SCROLLBAR_SIZE, SCROLLBAR_SIZE)
  }

  private syncMasks() {
    if (!this.initialized) {
      return
    }

    this.contentMask.clear()
    this.contentMask.setLayout(KEYBOARD_WIDTH, RULER_HEIGHT, Math.max(0, this.pixi.screen.width - KEYBOARD_WIDTH - SCROLLBAR_SIZE), Math.max(0, this.pixi.screen.height - RULER_HEIGHT - SCROLLBAR_SIZE))

    this.rulerMask.setLayout(0, 0, this.pixi.screen.width, RULER_HEIGHT)
  }

  private syncRuler() {
    if (!this.initialized) {
      return
    }

    this.horizontalRuler.setLayout(KEYBOARD_WIDTH, 0, Math.max(0, this.pixi.screen.width - KEYBOARD_WIDTH), RULER_HEIGHT)
    this.horizontalRuler.setViewport(this.scrollX, this.xZoom, this.timeSignature)
    this.layers.playhead.setLayout(this.pixi.screen.height, KEYBOARD_WIDTH, RULER_HEIGHT)
    this.layers.playhead.setViewport(this.scrollX, this.xZoom)
  }

  private drawRulerCorner() {
    if (!this.initialized) {
      return
    }

    this.rulerCorner.clear()
    this.rulerCorner.rect(0, 0, KEYBOARD_WIDTH, RULER_HEIGHT)
    this.rulerCorner.fill({ color: 0x202020 })
    this.rulerCorner.moveTo(KEYBOARD_WIDTH - 0.5, 0)
      .lineTo(KEYBOARD_WIDTH - 0.5, RULER_HEIGHT)
      .stroke({ color: 0x4f4f4f, width: 1 })
    this.rulerCorner.moveTo(0, RULER_HEIGHT - 0.5)
      .lineTo(KEYBOARD_WIDTH, RULER_HEIGHT - 0.5)
      .stroke({ color: 0x555555, width: 1 })
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function snapValue(value: number, division: number) {
  return Math.round(value / division) * division
}

function normalizeRect(start: { x: number; y: number }, end: { x: number; y: number }): NoteRect {
  const x = Math.min(start.x, end.x)
  const y = Math.min(start.y, end.y)
  return {
    x,
    y,
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  }
}

function rectContains(container: NoteRect, target: NoteRect) {
  return (
    target.x >= container.x &&
    target.y >= container.y &&
    target.x + target.width <= container.x + container.width &&
    target.y + target.height <= container.y + container.height
  )
}

function rectsIntersect(left: NoteRect, right: NoteRect) {
  return !(
    right.x > left.x + left.width ||
    right.x + right.width < left.x ||
    right.y > left.y + left.height ||
    right.y + right.height < left.y
  )
}

function getPatternBeatLength(pattern: Pattern) {
  return Math.max(pattern.durationBeats, ...pattern.notes.map((note) => note.startBeat + note.durationBeats), 16)
}

function defaultPitchName(pitch: number): string {
  const octave = Math.floor(pitch / 12) - 1
  return `${NOTE_NAMES[pitch % 12]}${octave}`
}
