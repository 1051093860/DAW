# MVP1 · Piano Roll（PixiJS）

## 打开方式

双击 Arrangement 中的 Clip → 打开独立 Piano Roll 窗口。

当前实现通过窗口 URL 查询参数指定模式和 pattern：
```typescript
const url = new URL(window.location.href)
url.searchParams.set('window', 'piano-roll')
url.searchParams.set('patternId', clip.patternId)
window.open(url.toString(), '_blank', 'popup=yes,width=1100,height=720')
```

独立窗口启动后会将 `openPatternId` 设置为传入的 `patternId`，并通过跨窗口同步拿到最新 `project` 和 `transport` 状态。

## 模块归属

- Piano Roll 已从 `@daw/timeline-editor` 拆分到独立包 `@daw/piano-roll-editor`。
- `@daw/timeline-editor` 仅负责 Arrangement。

---

## PianoRollApp 结构

```
PianoRollApp (PixiJS Application)
  Stage
    ├── KeyboardLayer     左侧钢琴键（88键，静态，点击试音）
    ├── GridLayer         背景格线（按 zoom 重绘）
    ├── NoteLayer         所有 Note Sprite
    └── PlayheadLayer     播放头
```

当前实现的 KeyboardLayer 会显示音名标签（例如 `C4 D4 E4` 等），默认格式是 `CDEFGAB + 八度数字`。

也支持由宿主注入自定义命名函数：
```typescript
type PitchNameProvider = (pitch: number) => string
```

可用于让乐器提供自己的音高显示名称。

---

## NoteSprite

```typescript
class NoteSprite extends Container {
  private bg      = new Graphics()
  private resizeHandle = new Graphics()  // 右端调整长度
  private note: Note

  constructor(note: Note, zoom: NoteZoom) {
    super()
    this.note = note
    this.addChild(this.bg, this.resizeHandle)
    this.eventMode = 'static'
    this.draw(zoom)
    this.setupInteraction(zoom)
  }

  draw({ xZoom, yZoom, scrollX, scrollPitch }: NoteZoom) {
    const x = (this.note.startBeat - scrollX) * xZoom
    const y = (127 - this.note.pitch - scrollPitch) * yZoom
    const w = Math.max(this.note.durationBeats * xZoom, 4)
    const h = yZoom - 1

    this.bg.clear()
        .roundRect(0, 0, w, h, 2)
        .fill({ color: velocityColor(this.note.velocity) })
    this.position.set(x, y)

    // resize handle（右端 6px）
    this.resizeHandle.clear()
        .rect(w - 6, 0, 6, h)
        .fill({ color: 0xffffff, alpha: 0.3 })
    this.resizeHandle.position.set(0, 0)
    this.resizeHandle.cursor = 'ew-resize'
  }

  private setupInteraction(zoom: NoteZoom) {
    // 移动：拖 bg
    this.bg.eventMode = 'static'
    this.bg.on('pointerdown', e => this.startMove(e, zoom))
    // 调整长度：拖 resizeHandle
    this.resizeHandle.eventMode = 'static'
    this.resizeHandle.on('pointerdown', e => this.startResize(e, zoom))
  }

  private startMove(e: FederatedPointerEvent, zoom: NoteZoom) {
    /* ... 类似 ClipSprite 拖拽，松手时 dispatch updateNote */
  }
  private startResize(e: FederatedPointerEvent, zoom: NoteZoom) {
    /* ... 拖拽调整 durationBeats，松手时 dispatch */
  }
}

interface NoteZoom { xZoom: number; yZoom: number; scrollX: number; scrollPitch: number }

function velocityColor(vel: number): number {
  // vel 0-127 → 蓝到红渐变
  const t = vel / 127
  const r = Math.round(t * 0x44 + (1-t) * 0x22)
  const g = Math.round(t * 0x88 + (1-t) * 0x55)
  const b = 0xcc
  return (r << 16) | (g << 8) | b
}
```

---

## 铅笔工具（画 Note）

```typescript
// PianoRollApp.ts
private tool: 'pencil' | 'select' = 'pencil'

private setupStageClick() {
  this.pixi.stage.eventMode = 'static'
  this.pixi.stage.on('pointerdown', (e) => {
    if (this.tool !== 'pencil') return
    if (e.target !== this.pixi.stage) return  // 点在 Note 上时不绘制新 Note

    const beat   = snap(this.xTobeat(e.globalX), this.snapDiv)
    const pitch  = this.yToPitch(e.globalY)
    const note: Note = {
      id: newId(), startBeat: beat, durationBeats: this.snapDiv,
      pitch, velocity: 100,
    }
    const patternId = useUIStore.getState().openPatternId!
    useProjectStore.getState().dispatch({
      op:      ops.addNote(patternId, note),
      inverse: ops.removeNote(patternId, note.id),
      desc: 'Add Note',
    })
  })
}
```

---

## 左侧钢琴键

```typescript
function drawKeyboard(g: Graphics, yZoom: number, scrollPitch: number) {
  g.clear()
  const WHITE_KEYS = [0,2,4,5,7,9,11]  // C D E F G A B（八度内白键半音）
  for (let pitch = 0; pitch <= 127; pitch++) {
    const y = (127 - pitch - scrollPitch) * yZoom
    const semitone = pitch % 12
    const isWhite = WHITE_KEYS.includes(semitone)
    g.rect(0, y, isWhite ? 36 : 24, yZoom - 0.5)
     .fill({ color: isWhite ? 0xf0f0f0 : 0x222222 })
  }
}
```

点击钢琴键试音：pointerdown → `engine.noteOn(pitch, 100)` → pointerup → `engine.noteOff(pitch)`

当前实现中，左侧键盘列宽已加宽用于容纳音名文本，黑白键均可显示标签。

---

## 标题栏工具（窗口顶部）

独立 Piano Roll 窗口标题栏内置常用编辑工具：

- `Select`：移动/拉伸 note
- `Pencil`：点击网格新增 note
- `Erase`：点击 note 删除
- `Snap`：常用吸附粒度（1/1, 1/2, 1/4, 1/8, 1/16）
- `Quantize`：按当前 Snap 粒度量化当前 pattern 内 note 起点

当前实现的快捷键与滚轮行为：

- `V`：切换到 `Select`
- `B` / `P`：切换到 `Pencil`
- `E`：切换到 `Erase`
- `Q`：按当前 Snap 粒度量化
- 按住 `Ctrl`：临时切到 `Select`
- 按住 `Alt`：临时切到 `Erase`
- `Ctrl + Wheel`：横向缩放时间轴
- `Shift + Wheel` 或触控板横向滚动：左右滚动
- 普通 `Wheel`：上下滚动音高范围

Note 的移动和拉伸现在都会跟随当前 Snap 设置，而不是固定写死到单一网格粒度。
Pencil 拖拽创建 note 时也允许同时上下跨行，从而直接决定落点 pitch。

---

## 量化（Q 键）

```typescript
function quantizeSelectedNotes(patternId: string, division: number) {
  const { project } = useProjectStore.getState()
  const pattern = project.patterns.find(p => p.id === patternId)!
  const selected = getSelectedNoteIds()

  selected.forEach(noteId => {
    const note = pattern.notes.find(n => n.id === noteId)!
    const quantizedStart = Math.round(note.startBeat / division) * division
    if (quantizedStart !== note.startBeat) {
      useProjectStore.getState().dispatch({
        op:      ops.updateNote(patternId, noteId, { startBeat: quantizedStart }),
        inverse: ops.updateNote(patternId, noteId, { startBeat: note.startBeat }),
        desc: 'Quantize',
      })
    }
  })
}
```
