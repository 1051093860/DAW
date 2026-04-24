import { Application, Container, Graphics, Rectangle, Text, type FederatedPointerEvent } from 'pixi.js'
import { HitSurface, Playhead, Ruler, Scrollbar, ScrollbarCorner, SelectionOverlay, TimeGrid, ViewportMask } from '@daw/pixi-ui'
import { createTrack, useTransportStore, useUIStore, useProjectStore } from '@daw/store'
import { ops, type Clip, type Project, type Track } from '@daw/project-model'
import { newId, type ClipId } from '@daw/shared-types'
import { ClipSprite } from './ClipSprite'

const TRACK_HEIGHT = 80
const DEFAULT_CLIP_DURATION_BEATS = 4
const DEFAULT_SNAP_DIVISION = 0.25
const MIN_ZOOM = 10
const MAX_ZOOM = 400
const RULER_HEIGHT = 22
const SCROLLBAR_SIZE = 8
const MIN_CLIP_BEATS = 0.25
const TRACK_HEADER_WIDTH = 120
const CONTENT_TOP = RULER_HEIGHT + 1
const ADD_TRACK_ROW_HEIGHT = 54
const TRACK_HEADER_LABEL_STYLE = { fontSize: 11, fill: 0xaaaaaa }
const TRACK_COLOR_SWATCHES = ['#4a7c9e', '#8f5ea7', '#3d8a63', '#b57a3f', '#a84f63', '#5b73b7', '#cf5f52', '#5f9f92']

type SelectionMode = 'window' | 'crossing'
type SelectionModifierMode = 'replace' | 'add' | 'toggle'

interface ClipRect {
  x: number
  y: number
  width: number
  height: number
}

interface ClipRef {
  clip: Clip
  trackId: Track['id']
  trackIndex: number
}

export class ArrangementApp {
  private pixi!: Application
  private layers = {
    grid: new TimeGrid(),
    trackHeaders: new Container(),
    interaction: new HitSurface(),
    trackLanes: new Container(),
    clips: new Container(),
    playhead: new Playhead(),
    ruler: new Container(),
    selection: new SelectionOverlay(),
    scrollbars: new Container(),
  }
  private contentMask = new ViewportMask()
  private headerMask = new ViewportMask()
  private rulerMask = new ViewportMask()
  private rulerCorner = new Graphics()
  private clipSprites = new Map<string, ClipSprite>()
  private clipLookup = new Map<string, ClipRef>()
  private selectedClipIds = new Set<string>()
  private selectedTrackId: Track['id'] | null = null
  private lastTrackHeaderTap: { trackId: Track['id']; time: number } | null = null
  private horizontalRuler = new Ruler()
  private horizontalScrollbar = new Scrollbar({
    orientation: 'horizontal',
    onChange: (value: number) => this.setScrollX(value),
    getGlobalPointFromClient: (clientX: number, clientY: number) => this.getCanvasPointFromClient(clientX, clientY),
  })
  private verticalScrollbar = new Scrollbar({
    orientation: 'vertical',
    onChange: (value: number) => this.setScrollY(value),
    getGlobalPointFromClient: (clientX: number, clientY: number) => this.getCanvasPointFromClient(clientX, clientY),
  })
  private scrollbarCorner = new ScrollbarCorner({
    getGlobalPointFromClient: (clientX, clientY) => this.getCanvasPointFromClient(clientX, clientY),
    onDrag: (deltaX, deltaY) => {
      this.setScrollX(this.scrollX + deltaX / Math.max(this.zoom, 1))
      this.setScrollY(this.scrollY + deltaY)
    },
  })
  private zoom = useUIStore.getState().arrangementZoom
  private scrollX = useUIStore.getState().arrangementScrollX
  private scrollY = useUIStore.getState().arrangementScrollY
  private currentProject = useProjectStore.getState().project
  private initialized = false
  private contentBeatLength = 16
  private timeSignature: [number, number] = useProjectStore.getState().project.timeSignature
  private readonly handleContextMenu = (e: MouseEvent) => {
    e.preventDefault()
  }
  private readonly handleKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null
    const isEditable = target instanceof HTMLInputElement || target instanceof HTMLSelectElement
    if (isEditable) {
      return
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && this.deleteSelectedClips()) {
      e.preventDefault()
    }
  }

  constructor(
    private canvas: HTMLCanvasElement,
    private onOpenFragmentEntry: (entryId: string) => void = (entryId) => {
      useUIStore.getState().set({ selectedFragmentEntryId: entryId as never, inspectorMode: 'fragment' })
    },
    private onRequestTrackRename?: (track: Track, bounds: { x: number; y: number; width: number; height: number }) => void
  ) {}

  async init() {
    this.pixi = new Application()
    await this.pixi.init({
      canvas: this.canvas,
      resolution: window.devicePixelRatio,
      autoDensity: true,
      antialias: true,
      background: '#1a1a1a',
      resizeTo: this.canvas.parentElement!,
    })

    this.pixi.stage.eventMode = 'static'
    this.layers.ruler.addChild(this.rulerCorner, this.horizontalRuler)
    this.layers.scrollbars.addChild(this.horizontalScrollbar, this.verticalScrollbar, this.scrollbarCorner)
    this.layers.grid.mask = this.contentMask
    this.layers.trackHeaders.mask = this.headerMask
    this.layers.interaction.mask = this.contentMask
    this.layers.trackLanes.mask = this.contentMask
    this.layers.clips.mask = this.contentMask
    this.layers.playhead.mask = this.contentMask
    this.layers.selection.mask = this.contentMask
    this.layers.ruler.mask = this.rulerMask
    Object.values(this.layers).forEach((layer) => this.pixi.stage.addChild(layer))
    this.pixi.stage.addChild(this.contentMask, this.headerMask, this.rulerMask)

    this.initialized = true
    this.scrollX = this.clampScrollX(this.scrollX)
    this.scrollY = this.clampScrollY(this.scrollY)
    this.setupInteraction()
    this.pixi.ticker.add(() => this.onTick())

    this.drawGrid()
    this.syncMasks()
    this.syncRuler()
    this.syncProject(useProjectStore.getState().project)
  }

  start() {}

  destroy() {
    this.canvas.removeEventListener('contextmenu', this.handleContextMenu)
    window.removeEventListener('keydown', this.handleKeyDown)
    this.pixi.ticker.stop()
    this.pixi.destroy({ removeView: true })
  }

  refreshViewport() {
    if (!this.initialized) {
      return
    }

    this.scrollX = this.clampScrollX(this.scrollX)
    this.scrollY = this.clampScrollY(this.scrollY)
    useUIStore.getState().set({
      arrangementScrollX: this.scrollX,
      arrangementScrollY: this.scrollY,
    })
    this.redrawViewport()
  }

  syncProject(project: Project) {
    this.currentProject = project
    this.timeSignature = project.timeSignature
    this.contentBeatLength = getProjectBeatLength(project)
    this.scrollX = this.clampScrollX(this.scrollX)
    this.scrollY = this.clampScrollY(this.scrollY)
    this.syncTracks(project.tracks)
    this.syncAllClips(project.tracks)
    this.syncScrollbars()
  }

  private onTick() {
    const beat = useTransportStore.getState().playheadBeat
    this.layers.playhead.setBeat(beat)
  }

  private syncTracks(tracks: Track[]) {
    this.syncInteractionLayer()

    const lanes = this.layers.trackLanes as Container
    const headers = this.layers.trackHeaders as Container
    lanes.removeChildren()
    headers.removeChildren()

    tracks.forEach((track, index) => {
      const lane = new Graphics()
      const y = CONTENT_TOP + index * TRACK_HEIGHT - this.scrollY
      lane.rect(TRACK_HEADER_WIDTH, y, Math.max(0, this.pixi.screen.width - TRACK_HEADER_WIDTH - SCROLLBAR_SIZE), TRACK_HEIGHT)
      lane.stroke({ color: 0x333333, width: 1 })
      lanes.addChild(lane)

      headers.addChild(this.createTrackHeader(track, index, y))
    })

    headers.addChild(this.createAddTrackHeader(tracks.length))
    lanes.addChild(this.createAddTrackLane(tracks.length))
  }

  private syncInteractionLayer() {
    this.layers.interaction.setLayout(TRACK_HEADER_WIDTH, CONTENT_TOP, Math.max(0, this.pixi.screen.width - TRACK_HEADER_WIDTH - SCROLLBAR_SIZE), Math.max(0, this.pixi.screen.height - CONTENT_TOP - SCROLLBAR_SIZE))
  }

  private createTrackHeader(track: Track, index: number, y: number) {
    const header = new Container()
    header.eventMode = 'static'

    const isSelected = this.selectedTrackId === track.id
    const background = new Graphics()
    const drawBackground = (hovered: boolean) => {
      background.clear()
      background.roundRect(4, y + 3, TRACK_HEADER_WIDTH - 8, TRACK_HEIGHT - 6, 10)
      background.fill({ color: isSelected ? 0x294056 : hovered ? 0x272c31 : 0x202020, alpha: 0.98 })
      background.stroke({ color: isSelected ? 0x6ca6d8 : hovered ? 0x5e6a75 : 0x333333, width: 1 })
    }
    drawBackground(false)
    header.addChild(background)

    const colorTag = new Graphics()
    colorTag.roundRect(10, y + 10, 5, TRACK_HEIGHT - 20, 3)
    colorTag.fill({ color: parseHexColor(track.color, 0x5d8db4), alpha: 1 })
    header.addChild(colorTag)

    const colorHitArea = new Graphics()
    colorHitArea.rect(6, y + 8, 16, TRACK_HEIGHT - 16)
    colorHitArea.fill({ color: 0xffffff, alpha: 0.001 })
    colorHitArea.eventMode = 'static'
    colorHitArea.cursor = 'pointer'
    colorHitArea.on('pointertap', (event) => {
      event.stopPropagation()
      this.cycleTrackColor(track)
    })
    header.addChild(colorHitArea)

    const label = new Text({ text: track.name, style: TRACK_HEADER_LABEL_STYLE })
    label.x = 22
    label.y = y + 10
    label.eventMode = 'none'
    header.addChild(label)

    const meta = new Text({ text: `Track ${index + 1}`, style: { fontSize: 10, fill: 0x6f7780 } })
    meta.x = 22
    meta.y = y + 28
    meta.eventMode = 'none'
    header.addChild(meta)

    const hint = new Text({ text: 'dbl-click rename', style: { fontSize: 9, fill: 0x5f6a73 } })
    hint.x = 22
    hint.y = y + 40
    hint.eventMode = 'none'
    header.addChild(hint)

    header.addChild(this.createTrackActionButton({ label: 'M', x: 22, y: y + 57, active: track.isMuted, activeColor: 0xb65d5d, onTap: () => this.toggleTrackMute(track) }))
    header.addChild(this.createTrackActionButton({ label: 'S', x: 52, y: y + 57, active: track.isSolo, activeColor: 0xc3a24d, onTap: () => this.toggleTrackSolo(track) }))

    const selectButton = new Graphics()
    selectButton.roundRect(82, y + 57, 28, 20, 6)
    selectButton.fill({ color: isSelected ? 0x6ca6d8 : 0x2b3138, alpha: isSelected ? 0.95 : 1 })
    selectButton.stroke({ color: isSelected ? 0xa3d1fb : 0x48515a, width: 1 })
    selectButton.eventMode = 'static'
    selectButton.cursor = 'pointer'
    selectButton.on('pointertap', (event) => {
      event.stopPropagation()
      this.selectTrack(track.id)
    })
    header.addChild(selectButton)

    const selectLabel = new Text({ text: 'SEL', style: { fontSize: 9, fill: isSelected ? 0x14202b : 0xbec7d0 } })
    selectLabel.x = 86
    selectLabel.y = y + 62
    selectLabel.eventMode = 'none'
    header.addChild(selectLabel)

    background.eventMode = 'static'
    background.cursor = 'pointer'
    background.hitArea = new Rectangle(4, y + 3, TRACK_HEADER_WIDTH - 8, TRACK_HEIGHT - 6)
    background.on('pointerover', () => drawBackground(true))
    background.on('pointerout', () => drawBackground(false))
    background.on('pointertap', (event) => {
      event.stopPropagation()
      this.handleTrackHeaderTap(track)
    })

    return header
  }

  private createTrackActionButton({ label, x, y, active, activeColor, onTap }: { label: string; x: number; y: number; active: boolean; activeColor: number; onTap: () => void }) {
    const button = new Container()
    const background = new Graphics()
    background.roundRect(x, y, 24, 20, 6)
    background.fill({ color: active ? activeColor : 0x2b3138, alpha: active ? 0.94 : 1 })
    background.stroke({ color: active ? 0xf0f0f0 : 0x48515a, width: 1 })
    button.addChild(background)

    const text = new Text({ text: label, style: { fontSize: 10, fill: active ? 0x0f1114 : 0xcdd6de, fontWeight: '700' } })
    text.x = x + 8
    text.y = y + 4
    text.eventMode = 'none'
    button.addChild(text)

    const hitTarget = new Graphics()
    hitTarget.roundRect(x - 2, y - 2, 28, 24, 7)
    hitTarget.fill({ color: 0xffffff, alpha: 0.001 })
    hitTarget.eventMode = 'static'
    hitTarget.cursor = 'pointer'
    hitTarget.hitArea = new Rectangle(x - 2, y - 2, 28, 24)
    hitTarget.on('pointertap', (event) => {
      event.stopPropagation()
      onTap()
    })
    button.addChild(hitTarget)

    return button
  }

  private createAddTrackHeader(trackCount: number) {
    const y = CONTENT_TOP + trackCount * TRACK_HEIGHT - this.scrollY
    const header = new Container()

    const background = new Graphics()
    const drawBackground = (hovered: boolean) => {
      background.clear()
      background.roundRect(4, y + 6, TRACK_HEADER_WIDTH - 8, ADD_TRACK_ROW_HEIGHT - 12, 12)
      background.fill({ color: hovered ? 0x2b5674 : 0x24435a, alpha: hovered ? 0.98 : 0.92 })
      background.stroke({ color: hovered ? 0xbde7ff : 0x8ec9f3, width: hovered ? 3 : 2 })
    }
    drawBackground(false)
    background.eventMode = 'static'
    background.cursor = 'pointer'
    background.on('pointerover', () => drawBackground(true))
    background.on('pointerout', () => drawBackground(false))
    background.on('pointertap', (event) => {
      event.stopPropagation()
      this.addTrack()
    })
    header.addChild(background)

    const plus = new Text({ text: '+', style: { fontSize: 22, fill: 0xeef8ff, fontWeight: '700' } })
    plus.x = 18
    plus.y = y + 12
    header.addChild(plus)

    const label = new Text({ text: 'Add Track', style: { fontSize: 12, fill: 0xeef8ff, fontWeight: '700' } })
    label.x = 42
    label.y = y + 13
    header.addChild(label)

    const hint = new Text({ text: 'Click to create', style: { fontSize: 10, fill: 0xb9d8ea } })
    hint.x = 42
    hint.y = y + 29
    header.addChild(hint)

    return header
  }

  private createAddTrackLane(trackCount: number) {
    const y = CONTENT_TOP + trackCount * TRACK_HEIGHT - this.scrollY
    const lane = new Graphics()
    const width = Math.max(0, this.pixi.screen.width - TRACK_HEADER_WIDTH - SCROLLBAR_SIZE)
    const drawLane = (hovered: boolean) => {
      lane.clear()
      lane.roundRect(TRACK_HEADER_WIDTH + 8, y + 8, Math.max(0, width - 16), ADD_TRACK_ROW_HEIGHT - 16, 12)
      lane.fill({ color: hovered ? 0x1c3445 : 0x132431, alpha: hovered ? 0.84 : 0.72 })
      lane.stroke({ color: hovered ? 0xa9dbff : 0x79bde9, alpha: 0.95, width: hovered ? 3 : 2 })
    }
    drawLane(false)
    lane.eventMode = 'static'
    lane.cursor = 'pointer'
    lane.on('pointerover', () => drawLane(true))
    lane.on('pointerout', () => drawLane(false))
    lane.on('pointertap', (event) => {
      event.stopPropagation()
      this.addTrack()
    })
    return lane
  }

  private addTrack() {
    const track = createTrack()
    this.selectedTrackId = track.id
  }

  private handleTrackHeaderTap(track: Track) {
    const now = performance.now()
    const previousTap = this.lastTrackHeaderTap
    const isDoubleTap = previousTap?.trackId === track.id && now - previousTap.time <= 320

    this.lastTrackHeaderTap = { trackId: track.id, time: now }

    if (isDoubleTap) {
      this.lastTrackHeaderTap = null
      this.beginTrackRename(track)
      return
    }

    this.selectTrack(track.id)
  }

  private selectTrack(trackId: Track['id']) {
    this.selectedTrackId = trackId
    this.setSelectedClips(new Set())
  }

  commitTrackRename(trackId: Track['id'], nextName: string) {
    const track = this.currentProject.tracks.find((candidate) => candidate.id === trackId)
    if (!track) {
      return
    }

    const trimmedName = nextName.trim()
    if (!trimmedName || trimmedName === track.name) {
      return
    }

    useProjectStore.getState().dispatch({
      op: ops.updateTrack(track.id, { name: trimmedName }),
      inverse: ops.updateTrack(track.id, { name: track.name }),
      desc: 'Rename Track',
    })
  }

  private beginTrackRename(track: Track) {
    this.onRequestTrackRename?.(track, {
      x: 22,
      y: CONTENT_TOP + this.currentProject.tracks.findIndex((candidate) => candidate.id === track.id) * TRACK_HEIGHT - this.scrollY + 8,
      width: TRACK_HEADER_WIDTH - 34,
      height: 22,
    })
  }

  private cycleTrackColor(track: Track) {
    const currentIndex = TRACK_COLOR_SWATCHES.indexOf(track.color)
    const nextColor = TRACK_COLOR_SWATCHES[(currentIndex + 1 + TRACK_COLOR_SWATCHES.length) % TRACK_COLOR_SWATCHES.length]!
    if (nextColor === track.color) {
      return
    }

    useProjectStore.getState().dispatch({
      op: ops.updateTrack(track.id, { color: nextColor }),
      inverse: ops.updateTrack(track.id, { color: track.color }),
      desc: 'Change Track Color',
    })
  }

  private toggleTrackMute(track: Track) {
    useProjectStore.getState().dispatch({
      op: ops.updateTrack(track.id, { isMuted: !track.isMuted }),
      inverse: ops.updateTrack(track.id, { isMuted: track.isMuted }),
      desc: track.isMuted ? 'Unmute Track' : 'Mute Track',
    })
  }

  private toggleTrackSolo(track: Track) {
    useProjectStore.getState().dispatch({
      op: ops.updateTrack(track.id, { isSolo: !track.isSolo }),
      inverse: ops.updateTrack(track.id, { isSolo: track.isSolo }),
      desc: track.isSolo ? 'Disable Track Solo' : 'Solo Track',
    })
  }

  private syncAllClips(tracks: Track[]) {
    this.clipLookup.clear()
    const seen = new Set<string>()
    tracks.forEach((track, trackIndex) => {
      track.placements.forEach((clip) => {
        seen.add(clip.id)
        this.clipLookup.set(clip.id, { clip, trackId: track.id, trackIndex })
        const fragment = this.currentProject.fragments.find((candidate) => candidate.id === clip.fragmentId)
        const label = fragment?.name ?? 'Fragment'
        const color = parseHexColor(fragment?.color ?? '#4a7c9e', 0x4a7c9e)
        if (!this.clipSprites.has(clip.id)) {
          const sprite = new ClipSprite(
            clip,
            track.id,
            label,
            color,
            trackIndex,
            this.zoom,
            this.scrollX,
            this.scrollY,
            (selectedClipId, event) => this.handleClipMoveStart(selectedClipId, event),
            (selectedClipId, event) => this.handleClipResizeStart(selectedClipId, event),
            (selectedClipId) => this.openPlacementEntry(selectedClipId)
          )
          this.clipSprites.set(clip.id, sprite)
          this.layers.clips.addChild(sprite)
        } else {
          this.clipSprites.get(clip.id)!.update(clip, trackIndex, this.zoom, this.scrollX, this.scrollY, this.selectedClipIds.has(clip.id), label, color)
        }
      })
    })

    for (const [id, sprite] of this.clipSprites) {
      if (!seen.has(id)) {
        sprite.destroy()
        this.clipSprites.delete(id)
        this.selectedClipIds.delete(id)
      }
    }
  }

  private drawGrid() {
    const { width, height } = this.pixi.screen
    const rowLines: number[] = []
    const trackStart = Math.floor(this.scrollY / TRACK_HEIGHT)
    const trackEnd = Math.ceil((this.scrollY + height) / TRACK_HEIGHT)
    for (let trackIndex = trackStart; trackIndex <= trackEnd; trackIndex++) {
      const y = CONTENT_TOP + trackIndex * TRACK_HEIGHT - this.scrollY
      rowLines.push(y)
    }

    this.layers.grid.setLayout(width, height)
    this.layers.grid.setViewport({
      scrollX: this.scrollX,
      pixelsPerBeat: this.zoom,
      timeSignature: this.timeSignature,
      leftGutter: TRACK_HEADER_WIDTH,
      topGutter: RULER_HEIGHT,
      rowLines,
    })
  }

  private setupInteraction() {
    this.canvas.addEventListener('contextmenu', this.handleContextMenu)
    window.addEventListener('keydown', this.handleKeyDown)

    this.canvas.addEventListener('pointerdown', (event) => {
      const point = this.getCanvasPoint(event)
      if (event.button !== 0 || point.y > RULER_HEIGHT || point.x < TRACK_HEADER_WIDTH) {
        return
      }

      const beat = snap(this.scrollX + (point.x - TRACK_HEADER_WIDTH) / this.zoom, DEFAULT_SNAP_DIVISION)
      useTransportStore.getState().previewScrub(beat)
    })

    const interactionLayer = this.layers.interaction

    interactionLayer.on('pointerdown', (e: FederatedPointerEvent) => {
      if (e.button === 0) {
        this.startSelectionMarquee(e, 'window')
      } else if (e.button === 2) {
        this.startSelectionMarquee(e, 'crossing')
      }
    })

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey) {
          const factor = e.deltaY > 0 ? 0.85 : 1.18
          this.setZoom(this.zoom * factor)
        } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
          this.setScrollX(this.scrollX + (e.deltaX || e.deltaY) / this.zoom)
        } else {
          this.setScrollY(this.scrollY + e.deltaY)
        }
        e.preventDefault()
      },
      { passive: false }
    )
  }

  private setZoom(zoom: number) {
    const nextZoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM)
    if (nextZoom === this.zoom) {
      return
    }

    this.zoom = nextZoom
    this.scrollX = this.clampScrollX(this.scrollX)
    useUIStore.getState().set({
      arrangementZoom: nextZoom,
      arrangementScrollX: this.scrollX,
    })
    this.redrawViewport()
  }

  private setScrollX(scrollX: number) {
    const nextScrollX = this.clampScrollX(scrollX)
    if (nextScrollX === this.scrollX) {
      return
    }

    this.scrollX = nextScrollX
    useUIStore.getState().set({ arrangementScrollX: nextScrollX })
    this.redrawViewport()
  }

  private setScrollY(scrollY: number) {
    const nextScrollY = this.clampScrollY(scrollY)
    if (nextScrollY === this.scrollY) {
      return
    }

    this.scrollY = nextScrollY
    useUIStore.getState().set({ arrangementScrollY: nextScrollY })
    this.redrawViewport()
  }

  private redrawViewport() {
    if (!this.initialized) {
      return
    }

    this.drawGrid()
    this.syncMasks()
    this.syncRuler()
    this.syncTracks(this.currentProject.tracks)
    this.syncAllClips(this.currentProject.tracks)
    this.syncScrollbars()
  }

  private startSelectionMarquee(event: FederatedPointerEvent, mode: SelectionMode) {
    event.stopPropagation()
    const start = this.clampContentPoint(this.getCanvasPointFromPointer(event))
    const modifierMode = this.getSelectionModifierMode(event)
    const baseSelection = modifierMode === 'replace' ? new Set<string>() : new Set(this.selectedClipIds)
    let current = start
    let dragging = false

    const updateSelection = () => {
      const rect = normalizeRect(start, current)
      dragging = rect.width > 2 || rect.height > 2
      if (!dragging) {
        this.layers.selection.clearMarquee()
        this.setSelectedClips(baseSelection)
        return
      }

      this.layers.selection.drawMarquee(rect, mode)
      const hitSelection = this.getSelectionFromRect(rect, mode)
      this.setSelectedClips(this.applySelectionModifier(baseSelection, hitSelection, modifierMode))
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
          this.setSelectedClips(new Set())
        } else {
          this.setSelectedClips(baseSelection)
        }
      }
      this.layers.selection.clearMarquee()
    }

    updateSelection()
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }

  private handleClipMoveStart(clipId: Clip['id'], event: FederatedPointerEvent) {
    event.stopPropagation()
    if (event.shiftKey) {
      this.setSelectedClips(this.toggleSelections(this.selectedClipIds, new Set([clipId])))
      return
    }

    const additiveSelection = this.isAdditiveSelectionEvent(event)
    const selectedIds = this.selectedClipIds.has(clipId)
      ? new Set(this.selectedClipIds)
      : additiveSelection
        ? this.mergeSelections(this.selectedClipIds, new Set([clipId]))
        : new Set([clipId])
    this.setSelectedClips(selectedIds)

    const originals = Array.from(selectedIds)
      .map((id) => this.clipLookup.get(id))
      .filter((clip): clip is ClipRef => Boolean(clip))
    const primaryClip = this.clipLookup.get(clipId)
    if (!primaryClip || originals.length === 0) {
      return
    }

    const copyOnDrag = additiveSelection
    const useGhostPreview = copyOnDrag || originals.length > 1
    const dragStartPoint = this.getCanvasPointFromPointer(event)
    const minBeat = Math.min(...originals.map((entry) => entry.clip.startBeat))
    const minTrackIndex = Math.min(...originals.map((entry) => entry.trackIndex))
    const maxTrackIndex = Math.max(...originals.map((entry) => entry.trackIndex))
    let beatDelta = 0
    let trackDelta = 0

    const onMove = (moveEvent: PointerEvent) => {
      const nextPoint = this.getCanvasPoint(moveEvent)
      const dx = nextPoint.x - dragStartPoint.x
      const dy = nextPoint.y - dragStartPoint.y
      beatDelta = snap(primaryClip.clip.startBeat + dx / this.zoom, DEFAULT_SNAP_DIVISION) - primaryClip.clip.startBeat
      beatDelta = Math.max(beatDelta, -minBeat)
      trackDelta = clamp(Math.round(dy / TRACK_HEIGHT), -minTrackIndex, this.currentProject.tracks.length - 1 - maxTrackIndex)

      const previewEntries = originals.map((entry) => ({
        ...entry,
        clip: {
          ...entry.clip,
          startBeat: entry.clip.startBeat + beatDelta,
        },
        trackIndex: entry.trackIndex + trackDelta,
      }))

      if (useGhostPreview) {
        this.layers.selection.drawGhostRects(previewEntries.map((entry) => this.getClipRect(entry)))
        return
      }

      for (const entry of previewEntries) {
        this.clipSprites.get(entry.clip.id)?.update(entry.clip, entry.trackIndex, this.zoom, this.scrollX, this.scrollY, true)
      }
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      this.layers.selection.clearGhosts()

      if (beatDelta === 0 && trackDelta === 0) {
        this.syncProject(useProjectStore.getState().project)
        return
      }

      const movedEntries = originals.map((entry) => ({
        ...entry,
        clip: {
          ...entry.clip,
          id: copyOnDrag ? newId<ClipId>() : entry.clip.id,
          startBeat: entry.clip.startBeat + beatDelta,
        },
        trackId: this.currentProject.tracks[entry.trackIndex + trackDelta]!.id,
        trackIndex: entry.trackIndex + trackDelta,
      }))

      useProjectStore.getState().dispatch({
        op: (draft) => {
          if (copyOnDrag) {
            for (const entry of movedEntries) {
              ops.addClip(entry.trackId, entry.clip)(draft)
            }
            return
          }

          for (let index = 0; index < originals.length; index++) {
            const original = originals[index]!
            const moved = movedEntries[index]!
            if (original.trackId === moved.trackId) {
              ops.updateClip(original.trackId, original.clip.id, { startBeat: moved.clip.startBeat })(draft)
              continue
            }

            ops.removeClip(original.trackId, original.clip.id)(draft)
            ops.addClip(moved.trackId, moved.clip)(draft)
          }
        },
        inverse: (draft) => {
          if (copyOnDrag) {
            for (const entry of movedEntries) {
              ops.removeClip(entry.trackId, entry.clip.id)(draft)
            }
            return
          }

          for (let index = 0; index < originals.length; index++) {
            const original = originals[index]!
            const moved = movedEntries[index]!
            if (original.trackId === moved.trackId) {
              ops.updateClip(original.trackId, original.clip.id, { startBeat: original.clip.startBeat })(draft)
              continue
            }

            ops.removeClip(moved.trackId, moved.clip.id)(draft)
            ops.addClip(original.trackId, original.clip)(draft)
          }
        },
        desc: copyOnDrag ? (originals.length > 1 ? 'Duplicate Clips' : 'Duplicate Clip') : originals.length > 1 ? 'Move Clips' : 'Move Clip',
      })

      if (copyOnDrag) {
        this.setSelectedClips(new Set(movedEntries.map((entry) => entry.clip.id)))
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }

  private handleClipResizeStart(clipId: Clip['id'], event: FederatedPointerEvent) {
    event.stopPropagation()
    const selectedIds = this.selectedClipIds.has(clipId) ? new Set(this.selectedClipIds) : new Set([clipId])
    this.setSelectedClips(selectedIds)

    const originals = Array.from(selectedIds)
      .map((id) => this.clipLookup.get(id))
      .filter((clip): clip is ClipRef => Boolean(clip))
    if (originals.length === 0) {
      return
    }

    const dragStartPoint = this.getCanvasPointFromPointer(event)
    const maxShrink = Math.min(...originals.map((entry) => entry.clip.durationBeats - MIN_CLIP_BEATS))
    const useGhostPreview = originals.length > 1
    let durationDelta = 0

    const onMove = (moveEvent: PointerEvent) => {
      const nextPoint = this.getCanvasPoint(moveEvent)
      const dx = nextPoint.x - dragStartPoint.x
      durationDelta = snap(dx / this.zoom, DEFAULT_SNAP_DIVISION)
      durationDelta = Math.max(durationDelta, -maxShrink)

      const previewEntries = originals.map((entry) => ({
        ...entry,
        clip: {
          ...entry.clip,
          durationBeats: Math.max(MIN_CLIP_BEATS, entry.clip.durationBeats + durationDelta),
        },
      }))

      if (useGhostPreview) {
        this.layers.selection.drawGhostRects(previewEntries.map((entry) => this.getClipRect(entry)))
        return
      }

      for (const entry of previewEntries) {
        this.clipSprites.get(entry.clip.id)?.update(entry.clip, entry.trackIndex, this.zoom, this.scrollX, this.scrollY, true)
      }
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      this.layers.selection.clearGhosts()

      if (durationDelta === 0) {
        this.syncProject(useProjectStore.getState().project)
        return
      }

      useProjectStore.getState().dispatch({
        op: (draft) => {
          for (const entry of originals) {
            ops.updateClip(entry.trackId, entry.clip.id, {
              durationBeats: Math.max(MIN_CLIP_BEATS, entry.clip.durationBeats + durationDelta),
            })(draft)
          }
        },
        inverse: (draft) => {
          for (const entry of originals) {
            ops.updateClip(entry.trackId, entry.clip.id, {
              durationBeats: entry.clip.durationBeats,
            })(draft)
          }
        },
        desc: originals.length > 1 ? 'Resize Clips' : 'Resize Clip',
      })
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }

  private syncScrollbars() {
    if (!this.initialized) {
      return
    }

    const horizontalLength = Math.max(0, this.pixi.screen.width - SCROLLBAR_SIZE)
    const verticalLength = Math.max(0, this.pixi.screen.height - CONTENT_TOP - SCROLLBAR_SIZE)

    this.horizontalScrollbar.setLayout(TRACK_HEADER_WIDTH, this.pixi.screen.height - SCROLLBAR_SIZE, horizontalLength, SCROLLBAR_SIZE)
    this.horizontalScrollbar.setMetrics(this.contentBeatLength, this.getVisibleBeatCount(), this.scrollX)

    this.verticalScrollbar.setLayout(this.pixi.screen.width - SCROLLBAR_SIZE, CONTENT_TOP, verticalLength, SCROLLBAR_SIZE)
    this.verticalScrollbar.setMetrics(this.getContentHeight(), Math.max(0, this.pixi.screen.height - CONTENT_TOP - SCROLLBAR_SIZE), this.scrollY)
    this.scrollbarCorner.setLayout(this.pixi.screen.width - SCROLLBAR_SIZE, this.pixi.screen.height - SCROLLBAR_SIZE, SCROLLBAR_SIZE)
  }

  private syncRuler() {
    if (!this.initialized) {
      return
    }

    this.horizontalRuler.setLayout(TRACK_HEADER_WIDTH, 0, Math.max(0, this.pixi.screen.width - TRACK_HEADER_WIDTH), RULER_HEIGHT)
    this.horizontalRuler.setViewport(this.scrollX, this.zoom, this.timeSignature)
    this.layers.playhead.setLayout(this.pixi.screen.height, TRACK_HEADER_WIDTH, CONTENT_TOP)
    this.layers.playhead.setViewport(this.scrollX, this.zoom)
    this.drawRulerCorner()
  }

  private syncMasks() {
    if (!this.initialized) {
      return
    }

    this.contentMask.setLayout(TRACK_HEADER_WIDTH, CONTENT_TOP, Math.max(0, this.pixi.screen.width - TRACK_HEADER_WIDTH - SCROLLBAR_SIZE), Math.max(0, this.pixi.screen.height - CONTENT_TOP - SCROLLBAR_SIZE))
    this.headerMask.setLayout(0, CONTENT_TOP, TRACK_HEADER_WIDTH, Math.max(0, this.pixi.screen.height - CONTENT_TOP - SCROLLBAR_SIZE))
    this.rulerMask.setLayout(0, 0, this.pixi.screen.width, RULER_HEIGHT)
  }

  private getVisibleBeatCount() {
    return Math.max(0, (this.pixi.screen.width - TRACK_HEADER_WIDTH - SCROLLBAR_SIZE) / Math.max(this.zoom, 1))
  }

  private getContentHeight() {
    const totalTrackHeight = this.currentProject.tracks.length * TRACK_HEIGHT + ADD_TRACK_ROW_HEIGHT
    return Math.max(totalTrackHeight, Math.max(0, this.pixi.screen.height - CONTENT_TOP - SCROLLBAR_SIZE))
  }

  private clampScrollX(scrollX: number) {
    return clamp(scrollX, 0, Math.max(0, this.contentBeatLength - this.getVisibleBeatCount()))
  }

  private clampScrollY(scrollY: number) {
    return clamp(scrollY, 0, Math.max(0, this.getContentHeight() - Math.max(0, this.pixi.screen.height - CONTENT_TOP - SCROLLBAR_SIZE)))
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

  private getCanvasPoint(event: { client?: { x: number; y: number }; clientX?: number; clientY?: number }) {
    if (event.client) {
      return this.getCanvasPointFromClient(event.client.x, event.client.y)
    }

    if (typeof event.clientX === 'number' && typeof event.clientY === 'number') {
      return this.getCanvasPointFromClient(event.clientX, event.clientY)
    }

    return { x: 0, y: 0 }
  }

  private getCanvasPointFromPointer(event: { client?: { x: number; y: number } }) {
    if (event.client) {
      return this.getCanvasPointFromClient(event.client.x, event.client.y)
    }

    return { x: 0, y: 0 }
  }

  private clampContentPoint(point: { x: number; y: number }) {
    return {
      x: clamp(point.x, TRACK_HEADER_WIDTH, this.pixi.screen.width - SCROLLBAR_SIZE),
      y: clamp(point.y, RULER_HEIGHT, this.pixi.screen.height),
    }
  }

  private getSelectionFromRect(rect: ClipRect, mode: SelectionMode) {
    const selectedIds = new Set<string>()
    for (const entry of this.clipLookup.values()) {
      const clipRect = this.getClipRect(entry)
      const matches = mode === 'crossing' ? rectsIntersect(rect, clipRect) : rectContains(rect, clipRect)
      if (matches) {
        selectedIds.add(entry.clip.id)
      }
    }

    return selectedIds
  }

  private getClipRect(entry: ClipRef): ClipRect {
    return {
      x: TRACK_HEADER_WIDTH + (entry.clip.startBeat - this.scrollX) * this.zoom,
      y: CONTENT_TOP + entry.trackIndex * TRACK_HEIGHT - this.scrollY + 2,
      width: Math.max(entry.clip.durationBeats * this.zoom, 2),
      height: TRACK_HEIGHT - 4,
    }
  }

  private drawRulerCorner() {
    this.rulerCorner.clear()
    this.rulerCorner.rect(0, 0, TRACK_HEADER_WIDTH, RULER_HEIGHT)
    this.rulerCorner.fill({ color: 0x202020 })
    this.rulerCorner.moveTo(TRACK_HEADER_WIDTH - 0.5, 0)
      .lineTo(TRACK_HEADER_WIDTH - 0.5, RULER_HEIGHT)
      .stroke({ color: 0x4f4f4f, width: 1 })
    this.rulerCorner.moveTo(0, RULER_HEIGHT - 0.5)
      .lineTo(TRACK_HEADER_WIDTH, RULER_HEIGHT - 0.5)
      .stroke({ color: 0x555555, width: 1 })
  }

  private setSelectedClips(selectedIds: Set<string>) {
    this.selectedClipIds = selectedIds
    if (selectedIds.size > 0) {
      const firstId = selectedIds.values().next().value as string | undefined
      const selectedEntry = firstId ? this.clipLookup.get(firstId) : null
      this.selectedTrackId = selectedEntry?.trackId ?? this.selectedTrackId
      const fragment = selectedEntry ? this.currentProject.fragments.find((candidate) => candidate.id === selectedEntry.clip.fragmentId) : null
      useUIStore.getState().set({
        selectedPlacementId: selectedEntry?.clip.id ?? null,
        selectedFragmentId: fragment?.id ?? null,
        selectedFragmentEntryId: fragment?.entries[0]?.id ?? null,
        inspectorMode: fragment ? 'fragment' : useUIStore.getState().inspectorMode,
      })
    } else {
      useUIStore.getState().set({ selectedPlacementId: null })
    }
    for (const [id, sprite] of this.clipSprites) {
      sprite.setSelected(this.selectedClipIds.has(id))
    }
    this.syncTracks(this.currentProject.tracks)
  }

  createPlacementFromFragment(fragmentId: string, clientX: number, clientY: number) {
    const fragment = this.currentProject.fragments.find((candidate) => candidate.id === fragmentId)
    if (!fragment) {
      return
    }

    const point = this.clampContentPoint(this.getCanvasPointFromClient(clientX, clientY))
    const trackIndex = clamp(Math.floor((point.y - CONTENT_TOP + this.scrollY) / TRACK_HEIGHT), 0, this.currentProject.tracks.length - 1)
    const track = this.currentProject.tracks[trackIndex]
    if (!track) {
      return
    }

    const placement: Clip = {
      id: newId<ClipId>(),
      fragmentId: fragment.id,
      startBeat: snap(this.scrollX + (point.x - TRACK_HEADER_WIDTH) / this.zoom, DEFAULT_SNAP_DIVISION),
      durationBeats: fragment.lengthBeats || DEFAULT_CLIP_DURATION_BEATS,
      isMuted: false,
    }

    useProjectStore.getState().dispatch({
      op: ops.addPlacement(track.id, placement),
      inverse: ops.removePlacement(track.id, placement.id),
      desc: 'Place Fragment',
    })

    this.setSelectedClips(new Set([placement.id]))
  }

  private openPlacementEntry(placementId: Clip['id']) {
    const selected = this.clipLookup.get(placementId)
    if (!selected) {
      return
    }

    const fragment = this.currentProject.fragments.find((candidate) => candidate.id === selected.clip.fragmentId)
    const entryId = fragment?.entries[0]?.id
    if (fragment) {
      useUIStore.getState().set({
        selectedFragmentId: fragment.id,
        selectedPlacementId: selected.clip.id,
        selectedFragmentEntryId: entryId ?? null,
        inspectorMode: 'fragment',
      })
    }
    if (entryId) {
      this.onOpenFragmentEntry(entryId)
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
      return 'toggle' as const
    }

    if (this.isAdditiveSelectionEvent(event)) {
      return 'add' as const
    }

    return 'replace' as const
  }

  private isAdditiveSelectionEvent(event: { ctrlKey?: boolean; metaKey?: boolean }) {
    return Boolean(event.ctrlKey || event.metaKey)
  }

  private deleteSelectedClips() {
    const selectedEntries = Array.from(this.selectedClipIds)
      .map((id) => this.clipLookup.get(id))
      .filter((entry): entry is ClipRef => Boolean(entry))
    if (selectedEntries.length === 0) {
      return false
    }

    useProjectStore.getState().dispatch({
      op: (draft) => {
        for (const entry of selectedEntries) {
          ops.removeClip(entry.trackId, entry.clip.id)(draft)
        }
      },
      inverse: (draft) => {
        for (const entry of selectedEntries) {
          ops.addClip(entry.trackId, entry.clip)(draft)
        }
      },
      desc: selectedEntries.length > 1 ? 'Delete Clips' : 'Delete Clip',
    })
    this.setSelectedClips(new Set())
    return true
  }
}

function parseHexColor(value: string, fallback: number) {
  const normalized = value.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return fallback
  }

  return Number.parseInt(normalized, 16)
}

function snap(beat: number, div: number): number {
  return Math.round(beat / div) * div
}

function normalizeRect(start: { x: number; y: number }, end: { x: number; y: number }): ClipRect {
  const x = Math.min(start.x, end.x)
  const y = Math.min(start.y, end.y)
  return {
    x,
    y,
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function rectContains(container: ClipRect, target: ClipRect) {
  return (
    target.x >= container.x &&
    target.y >= container.y &&
    target.x + target.width <= container.x + container.width &&
    target.y + target.height <= container.y + container.height
  )
}

function rectsIntersect(left: ClipRect, right: ClipRect) {
  return !(
    right.x > left.x + left.width ||
    right.x + right.width < left.x ||
    right.y > left.y + left.height ||
    right.y + right.height < left.y
  )
}

function getProjectBeatLength(project: Project) {
  return Math.max(
    16,
    ...project.tracks.flatMap((track) => track.placements.map((clip) => clip.startBeat + clip.durationBeats)),
    ...project.patterns.map((pattern) => pattern.durationBeats)
  )
}

