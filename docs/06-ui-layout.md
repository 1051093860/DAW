# UI 架构 · 面板布局 · 渲染区划分

---

## 桌面布局总览

```
┌─────────────────────────────────────────────────────────────────────────┐
│  MenuBar  File · Edit · View · Transport · Devices · Livecoding · Help  │
├─────────────────────────────────────────────────────────────────────────┤
│  Toolbar                                                                │
│  [▶ ‖ ■ ⏺]  BPM:[120.0]  [4/4]  Q:[1/16▾]  [Snap✓]  [──Zoom──]  CPU% │
├──────────┬──────────────────────────────────────────┬───────────────────┤
│          │                                          │                  │
│  Left    │         Main Workspace                   │  Right           │
│  Panel   │         （可切换 Arrangement / Piano Roll）│  Inspector       │
│  220px   │                                          │  260px           │
│          │  ┌────────────────────────────────────┐  │                  │
│ ·Project │  │  [Arrangement Tab] [PianoRoll Tab] │  │  ·Track          │
│  Files   │  ├────────────────────────────────────┤  │   Name / Color   │
│          │  │  ARRANGEMENT  ← PixiJS Canvas →    │  │  ·Device Chain   │
│ ·Sound   │  │                                    │  │   (折叠/展开)    │
│  Library │  │  Track 1 ███░░░░███ ░░░░████       │  │  ·Parameters     │
│          │  │  Track 2   ████░░░░░████            │  │   (旋钮/推子)    │
│ ·Live    │  │  ...                                │  │  ·Automation     │
│  Snippets│  │  ──────────────────── Playhead      │  │   Bindings      │
│          │  └────────────────────────────────────┘  │  ·Code Var       │
│ ·Pattern │                                          │   Bindings      │
│  Browser │                                          │                  │
├──────────┴──────────────────────────────────────────┴───────────────────┤
│  Bottom Panel   [Mixer] [LiveCode] [Console] [Automation] [Parameter Graph] │
│                                                                         │
│  (Mixer 时)：通道条 + 推子 + 发送                                          │
│  (LiveCode 时)：Monaco Editor 全宽                                        │
│  (Console 时)：运行日志 / MIDI monitor                                    │
│  高度可调节，默认 240px                                                    │
└─────────────────────────────────────────────────────────────────────────┘
│  StatusBar  项目名 · 采样率 · 延迟 · ASIO设备 · CPU · RAM · 时钟          │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## React vs PixiJS 区域划分

| 区域 | 技术 | 原因 |
|------|------|------|
| MenuBar | React DOM | 纯声明式，原生样式，无性能压力 |
| Toolbar | React DOM | 按钮/输入框，无需逐帧更新 |
| Left Panel（树形列表） | React + 虚拟列表 | 层级结构适合声明式，虚拟化处理大列表 |
| **Arrangement（编排器）** | **PixiJS v8** | 数千 Clip，拖拽/缩放需 60fps；DOM 不可行 |
| **Piano Roll** | **PixiJS v8** | note 密度高，选框/拖拽需逐像素响应 |
| **Automation Curve Editor** | **PixiJS v8** | 贝塞尔点实时拖拽，插值曲线逐帧绘制 |
| Right Inspector | React DOM | 表单式，数据量少 |
| Mixer 通道条 | React DOM | 静态布局，推子用 CSS transform |
| **Mixer Meter（电平表）** | **Canvas 2D** | 60fps 更新，但数据量小，纯 Canvas 即可 |
| **Playhead 刷新** | PixiJS（属于 Arrangement） | 每帧更新 x 坐标，PixiJS Graphics |
| Monaco Editor（LiveCode） | Monaco 自带渲染器 | 不干预，Monaco 内部用自己的 Canvas |
| StatusBar | React DOM | 文字信息 |

---

## PixiJS 时间线渲染架构

### 层级结构

```
PixiJS Application（单个 Canvas 铺满工作区）
  └── Stage
        ├── BackgroundLayer
        │     ├── GridGraphics      （横/纵格线，静态，仅缩放时重绘）
        │     └── BeatNumbersText[] （拍号标记，虚拟化，仅 viewport 内）
        │
        ├── TrackLaneLayer
        │     └── TrackLaneGraphics[]（轨道背景色，高度可调）
        │
        ├── ClipLayer
        │     └── ClipContainer[]   （每个 Clip 一个 Container）
        │           ├── ClipBG       Graphics（圆角矩形）
        │           ├── ClipLabel    Text
        │           └── ClipContent  Graphics（mini note preview）
        │
        ├── AutomationLayer         （自动化曲线，叠加在 Clip 上方）
        │
        ├── PlayheadLayer
        │     └── PlayheadLine      Graphics（每帧更新 x）
        │
        └── SelectionLayer
              └── SelectionRect     Graphics（框选时显示）
```

### 虚拟化策略

```typescript
// packages/timeline-editor/src/shared/viewport-culling.ts
class ViewportCuller {
  private visibleClips = new Set<ClipId>()

  update(viewport: Rectangle, clips: Clip[], zoomLevel: number) {
    const viewBeatStart = viewport.x / zoomLevel
    const viewBeatEnd   = (viewport.x + viewport.width) / zoomLevel

    for (const clip of clips) {
      const wasVisible = this.visibleClips.has(clip.id)
      const isVisible  = clip.startBeat < viewBeatEnd &&
                         clip.startBeat + clip.durationBeats > viewBeatStart

      if (isVisible && !wasVisible) {
        this.onClipEnterViewport(clip)    // 从对象池取 Container，设置数据
        this.visibleClips.add(clip.id)
      } else if (!isVisible && wasVisible) {
        this.onClipLeaveViewport(clip.id) // 归还对象池
        this.visibleClips.delete(clip.id)
      }
    }
  }
}
```

### Zustand → PixiJS 的细粒度更新

```typescript
// 不做全量刷新，只订阅变更的 Clip
useEffect(() => {
  const unsub = useProjectStore.subscribe(
    state => state.clips.get(clipId),
    (clip) => {
      if (!clip) return
      // 只更新这个 Clip 对应的 Sprite 属性
      sprite.x = clip.startBeat * zoomLevel
      sprite.width = clip.durationBeats * zoomLevel
      // 不重建，不重新渲染整个 Stage
    },
    { equalityFn: shallowEqual }
  )
  return unsub
}, [clipId])
```

---

## 面板布局系统（Dock）

不用第三方库（避免不可控依赖），自实现轻量 Dock：

```typescript
// apps/desktop/src/layout/types.ts
type PanelNode =
  | { kind: 'split';  direction: 'h' | 'v';  children: PanelNode[];  sizes: number[] }
  | { kind: 'tabs';   tabs: PanelTab[];       activeIndex: number }
  | { kind: 'leaf';   panelId: string;        minSize: number }

interface PanelTab {
  id: string
  title: string
  icon?: string
  closeable: boolean
}
```

面板拖拽时使用 CSS resize handle + ResizeObserver，不引入 DnD 库（减少与 PixiJS 事件系统的冲突）。

---

## 关键 React 组件结构

```
App
├── Shell
│   ├── MenuBar
│   ├── Toolbar
│   └── StatusBar
└── WorkspaceLayout  （Dock 系统）
    ├── LeftPanel
    │   ├── ProjectFilesTree
    │   ├── SoundLibrary
    │   └── LiveSnippetsPanel
    ├── CenterPanel
    │   ├── ArrangementView   ← PixiJS 挂载点（React 只负责生命周期）
    │   └── PianoRollView     ← PixiJS 挂载点
    ├── RightPanel
    │   └── Inspector
    │       ├── TrackInfoSection
    │       ├── DeviceChainSection
    │       ├── ParameterListSection
    │       └── BindingsSection
    └── BottomPanel
        ├── MixerView
        ├── LiveCodeView      ← Monaco 挂载点
        ├── ConsoleView
        └── ParameterGraphView
```

---

## Windows DPI / 高分辨率适配

PixiJS Canvas 需要处理 `window.devicePixelRatio`：

```typescript
const app = new Application()
await app.init({
  canvas: canvasRef.current,
  resolution: window.devicePixelRatio,  // 2.0 on 200% DPI
  autoDensity: true,                    // 自动设置 canvas style 宽高
  antialias: true,
})
```

Electron `app.commandLine.appendSwitch('high-dpi-support', '1')` 确保 Chromium 正确上报 DPI。
