# MVP1 · 项目脚手架

## monorepo 初始化

```bash
mkdir daw-host && cd daw-host
pnpm init
pnpm add -D turbo
```

**`pnpm-workspace.yaml`**
```yaml
packages:
  - 'apps/*'
  - 'packages/*'
```

**`turbo.json`**
```json
{
  "$schema": "https://turborepo.org/schema.json",
  "tasks": {
    "build": { "dependsOn": ["^build"], "outputs": ["dist/**"] },
    "dev":   { "persistent": true, "cache": false }
  }
}
```

---

## Electron 应用 (`apps/desktop`)

当前实现中，主窗口承载 Arrangement；双击 Clip 后通过 `window.open()` 打开独立 Piano Roll 窗口。两个 renderer 通过共享 URL 参数区分窗口模式，并通过跨窗口同步共享 `project` / `transport` 状态。Electron main 仅负责 shell；native 音频桥接由 `preload.ts` 懒加载提供。

### 依赖

```bash
cd apps/desktop
pnpm add electron electron-builder
pnpm add -D @electron/typescript-definitions
```

### 关键文件

**`electron/main.ts`**
```typescript
import { app, BrowserWindow, Menu } from 'electron'
import path from 'node:path'

let win: BrowserWindow | null = null

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1440, height: 900,
    minWidth: 900, minHeight: 600,
    // 无系统标题栏，自定义标题栏
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1a1a1a', symbolColor: '#aaa', height: 28 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win.loadURL(
    process.env.VITE_DEV_SERVER_URL ?? `file://${path.join(__dirname, '../dist/index.html')}`
  )
  buildMenu()
})

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File',      submenu: [
      { label: 'New Project',  accelerator: 'CmdOrCtrl+N', click: () => ipcSend('file:new') },
      { label: 'Open...',      accelerator: 'CmdOrCtrl+O', click: () => ipcSend('file:open') },
      { label: 'Save',         accelerator: 'CmdOrCtrl+S', click: () => ipcSend('file:save') },
      { type: 'separator' },
      { role: 'quit' },
    ]},
    { label: 'Edit',      submenu: [
      { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => ipcSend('edit:undo') },
      { label: 'Redo', accelerator: 'CmdOrCtrl+Y', click: () => ipcSend('edit:redo') },
    ]},
    { label: 'Transport', submenu: [
      { label: 'Play/Stop', accelerator: 'Space', click: () => ipcSend('transport:toggle') },
    ]},
  ]))
}

function ipcSend(channel: string) {
  win?.webContents.send(channel)
}
```

当前实现里，`main.ts` 不再加载 `audio-engine.node`，也不持有 project/history/transport。

**`electron/preload.ts`**
```typescript
import { contextBridge, ipcRenderer } from 'electron'
import path from 'node:path'

let audioEngine: NativeAudioEngine | null = null

function getAudioEngine() {
  if (audioEngine) return audioEngine
  const enginePath = path.join(__dirname, '../../../native/audio-engine/audio-engine.win32-x64-msvc.node')
  const mod = require(enginePath) as NativeAudioEngineModule
  audioEngine = mod.AudioEngine.create()
  return audioEngine
}

contextBridge.exposeInMainWorld('electron', {
  // 文件操作（主进程 → 渲染进程 命令）
  onMenuAction: (cb: (channel: string) => void) => {
    const channels = ['file:new','file:open','file:save','edit:undo','edit:redo','transport:toggle']
    channels.forEach(ch => ipcRenderer.on(ch, () => cb(ch)))
    return () => channels.forEach(ch => ipcRenderer.removeAllListeners(ch))
  },
  // 工程文件 IO（渲染进程 → 主进程）
  saveProjectFile: (data: string) => ipcRenderer.invoke('project:save', data),
  openProjectFile: ()            => ipcRenderer.invoke('project:open'),
  // 音频桥接（preload → native addon）
  AudioEngine: {
    create: async () => getAudioEngine() !== null,
    play: () => getAudioEngine()?.play(),
    stop: () => getAudioEngine()?.stop(),
    getPlayheadSample: async () => getAudioEngine()?.getPlayheadSample() ?? 0,
  },
})
```

---

## React 入口布局

**`src/App.tsx`**
```tsx
import { MenuBar }    from './shell/MenuBar'
import { Toolbar }    from './shell/Toolbar'
import { StatusBar }  from './shell/StatusBar'
import { WorkspaceLayout } from './layout/WorkspaceLayout'

export function App() {
  return (
    <div className="app-root">
      <MenuBar />
      <Toolbar />
      <WorkspaceLayout />
      <StatusBar />
    </div>
  )
}
```

**`src/layout/WorkspaceLayout.tsx`** — 三栏固定骨架，MVP1 不做可拖动 Dock：
```tsx
export function WorkspaceLayout() {
  return (
    <div className="workspace">
      <aside className="panel-left">   {/* 220px，项目文件树占位 */} </aside>
      <main  className="panel-center"> {/* flex-1，Arrangement 主编辑区 */} </main>
      <aside className="panel-right">  {/* 260px，Inspector 占位 */} </aside>
    </div>
  )
}
```

独立 Piano Roll 窗口复用同一个 `App` 入口，但通过查询参数 `?window=piano-roll&patternId=...` 渲染专用布局。

CSS 骨架（`src/styles/layout.css`）：
```css
.app-root    { display: flex; flex-direction: column; height: 100vh; background: #1a1a1a; color: #e0e0e0; }
.workspace   { display: flex; flex: 1; overflow: hidden; }
.panel-left  { width: 220px; flex-shrink: 0; border-right: 1px solid #333; }
.panel-center{ flex: 1; overflow: hidden; }
.panel-right { width: 260px; flex-shrink: 0; border-left: 1px solid #333; }
```

---

## 工程文件 IO

`main.ts` 中注册：
```typescript
import { ipcMain, dialog, app } from 'electron'
import fs from 'node:fs/promises'

ipcMain.handle('project:save', async (_, data: string) => {
  const { filePath, canceled } = await dialog.showSaveDialog({
    defaultPath: path.join(app.getPath('documents'), 'untitled.dawproject'),
    filters: [{ name: 'DAW Project', extensions: ['dawproject'] }],
  })
  if (canceled || !filePath) return null
  await fs.writeFile(filePath, data, 'utf-8')
  return filePath
})

ipcMain.handle('project:open', async () => {
  const { filePaths, canceled } = await dialog.showOpenDialog({
    filters: [{ name: 'DAW Project', extensions: ['dawproject'] }],
    properties: ['openFile'],
  })
  if (canceled || !filePaths[0]) return null
  return fs.readFile(filePaths[0], 'utf-8')
})
```

当前实现不再使用 `audio:*` IPC channel；音频命令从 renderer 经 `contextBridge` 直接进入 preload 内的 native addon。
