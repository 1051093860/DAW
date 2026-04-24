# MVP1 · Arrangement 编排器（PixiJS）

## 组件挂载

```tsx
// packages/timeline-editor/src/arrangement/ArrangementView.tsx
import { useEffect, useRef } from 'react'
import { ArrangementApp } from './ArrangementApp'

export function ArrangementView() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const appRef   = useRef<ArrangementApp | null>(null)

  useEffect(() => {
    const app = new ArrangementApp(canvasRef.current!)
    appRef.current = app
    app.init().then(() => app.start())
    return () => app.destroy()
  }, [])

  // 把 Zustand store 变更 bridge 给 PixiJS（不触发 React 重渲染）
  useEffect(() => {
    const unsub = useProjectStore.subscribe(
      s => s.project,
      proj => appRef.current?.syncProject(proj),
    )
    return unsub
  }, [])

  return <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
}
```

---

## ArrangementApp（PixiJS 核心）

```typescript
// packages/timeline-editor/src/arrangement/ArrangementApp.ts
import { Application, Container, Graphics, Rectangle, Text } from 'pixi.js'

export class ArrangementApp {
  private pixi!: Application
  private layers = {
    grid:       new Graphics(),
    interaction:new Graphics(),
    trackLanes: new Container(),
    clips:      new Container(),
    playhead:   new Container(),
    selection:  new Graphics(),
  }
  private clipSprites = new Map<string, ClipSprite>() // clipId → sprite
  private zoom = 40          // px per beat（同步自 ui-store）
  private scrollX = 0        // beat offset
  private currentProject = useProjectStore.getState().project

  constructor(private canvas: HTMLCanvasElement) {}

  async init() {
    this.pixi = new Application()
    await this.pixi.init({
      canvas: this.canvas,
      resolution: window.devicePixelRatio,
      autoDensity: true,
      antialias: true,
      backgroundColor: 0x1a1a1a,
      resizeTo: this.canvas.parentElement!,
    })
    this.pixi.stage.eventMode = 'static'
    // 层顺序
    Object.values(this.layers).forEach(l => this.pixi.stage.addChild(l))
    this.setupInteraction()
    this.pixi.ticker.add(() => this.onTick())
  }

  // 每帧：只更新播放头位置
  private onTick() {
    const beat = useTransportStore.getState().playheadBeat
    const x = (beat - this.scrollX) * this.zoom
    const ph = this.layers.playhead.children[0] as Graphics
    if (ph) ph.x = x
  }

  // 由 Zustand subscribe 驱动（非每帧，只在数据变更时）
  syncProject(project: Project) {
    this.currentProject = project
    this.syncTracks(project.tracks)
    this.syncAllClips(project.tracks)
  }

  private syncInteractionLayer(trackCount: number) {
    const layer = this.layers.interaction as Graphics
    const height = Math.max(trackCount * TRACK_HEIGHT, this.pixi.screen.height)
    layer.clear()
    layer.rect(0, 0, this.pixi.screen.width, height)
    layer.fill({ color: 0x000000, alpha: 0 })
    layer.hitArea = new Rectangle(0, 0, this.pixi.screen.width, height)
    layer.eventMode = 'static'
  }

  private syncAllClips(tracks: Track[]) {
    const seen = new Set<string>()
    tracks.forEach((track, trackIndex) => {
      track.clips.forEach(clip => {
        seen.add(clip.id)
        if (!this.clipSprites.has(clip.id)) {
          const sprite = new ClipSprite(clip, track, trackIndex, this.zoom)
          this.clipSprites.set(clip.id, sprite)
          this.layers.clips.addChild(sprite)
        } else {
          this.clipSprites.get(clip.id)!.update(clip, trackIndex, this.zoom, this.scrollX)
        }
      })
    })
    // 移除已删除的 Clip
    for (const [id, sprite] of this.clipSprites) {
      if (!seen.has(id)) { sprite.destroy(); this.clipSprites.delete(id) }
    }
  }
  // ... grid / playhead / selection 绘制方法
}
```

当前实现额外包含一个透明的 `interaction` layer，用来承接空白轨道区域的双击，从而创建新的 `Pattern + Clip`。

---

## ClipSprite

```typescript
class ClipSprite extends Container {
  private bg    = new Graphics()
  private resizeHandle = new Graphics()
  private label = new Text({ style: { fontSize: 11, fill: 0xeeeeee } })

  constructor(clip: Clip, track: Track, trackIndex: number, zoom: number) {
    super()
    this.addChild(this.bg, this.resizeHandle, this.label)
    this.eventMode = 'static'
    this.cursor = 'pointer'
    this.update(clip, trackIndex, zoom, 0)
    this.setupInteraction(clip)
  }

  update(clip: Clip, trackIndex: number, zoom: number, scrollX: number) {
    const x = (clip.startBeat - scrollX) * zoom
    const w = clip.durationBeats * zoom
    const y = trackIndex * TRACK_HEIGHT + 2
    const h = TRACK_HEIGHT - 4

    this.x = x
    this.bg.clear()
        .roundRect(0, y, Math.max(w, 2), h, 4)
        .fill({ color: 0x4a7c9e, alpha: clip.isMuted ? 0.4 : 1 })

    this.resizeHandle.clear()
        .roundRect(Math.max(w - 8, 0), y, 8, h, 2)
        .fill({ color: 0xffffff, alpha: 0.24 })

    this.label.text = clip.id.slice(0, 8)  // TODO: 显示 pattern name
    this.label.x = 4; this.label.y = y + 4
  }

  private setupInteraction(clip: Clip) {
    // 主体拖拽：本地预览，松手后 dispatch updateClip(startBeat)
    // 右侧 handle：本地预览，松手后 dispatch updateClip(durationBeats)
    // 双击主体：打开独立 Piano Roll 窗口
  }
}

const TRACK_HEIGHT = 80
function snap(beat: number, div: number) { return Math.round(beat / div) * div }
```

当前实现采用“本地预览，松手提交”的方式，避免拖拽每一帧都写入全局 store，保证 Arrangement 交互稳定。

双击现有 Clip 会打开独立 Piano Roll 窗口，而不是在中心面板切换 tab。

---

## 放置 Clip

当前实现支持在空白轨道区域双击创建 Clip：

```typescript
interactionLayer.on('pointerup', (e) => {
  if (e.target !== interactionLayer || e.detail < 2) return

  const trackIndex = Math.floor(e.globalY / TRACK_HEIGHT)
  const track = project.tracks[trackIndex]
  if (!track) return

  const patternId = newId<PatternId>()
  const clipId = newId<ClipId>()
  const startBeat = snap(scrollX + e.globalX / zoom, 0.25)

  dispatch({
    op: (draft) => {
      ops.addPattern({ id: patternId, name: 'Pattern N', durationBeats: 4, notes: [] })(draft)
      ops.addClip(track.id, {
        id: clipId,
        patternId,
        startBeat,
        durationBeats: 4,
        isMuted: false,
      })(draft)
    },
    inverse: (draft) => {
      ops.removeClip(track.id, clipId)(draft)
      ops.removePattern(patternId)(draft)
    },
    desc: 'Add Clip',
  })
})
```

---

## 时间轴缩放 & 滚动

```typescript
// 挂在 canvas 上
canvas.addEventListener('wheel', (e) => {
  if (e.ctrlKey) {
    // Ctrl+滚轮：缩放
    const factor = e.deltaY > 0 ? 0.85 : 1.18
    const newZoom = clamp(zoom * factor, 10, 400)
    useUIStore.getState().set({ arrangementZoom: newZoom })
    syncAllClips(currentProject.tracks)
  } else {
    // 纯滚轮：水平滚动
    const newScrollX = Math.max(0, scrollX + e.deltaX / zoom)
    useUIStore.getState().set({ arrangementScrollX: newScrollX })
    syncAllClips(currentProject.tracks)
  }
  e.preventDefault()
}, { passive: false })
```

---

## 格线绘制（静态层，仅缩放/滚动时重绘）

```typescript
function drawGrid(g: Graphics, zoom: number, scrollX: number, width: number, height: number, bpm: number) {
  g.clear()
  const beatStart = Math.floor(scrollX)
  const beatEnd   = Math.ceil(scrollX + width / zoom)

  for (let b = beatStart; b <= beatEnd; b++) {
    const x = (b - scrollX) * zoom
    const isBar = b % 4 === 0
    g.moveTo(x, 0).lineTo(x, height)
     .stroke({ color: isBar ? 0x444444 : 0x2a2a2a, width: isBar ? 1 : 0.5 })
  }
}
```
