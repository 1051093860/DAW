# MVP1 · 数据模型 + Store + Undo/Redo

## `packages/project-model`

纯 TS，零外部依赖。MVP1 只需以下实体：

```typescript
// src/entities/index.ts

export type ProjectId = string & { __brand: 'ProjectId' }
export type TrackId   = string & { __brand: 'TrackId' }
export type ClipId    = string & { __brand: 'ClipId' }
export type PatternId = string & { __brand: 'PatternId' }
export const newId = () => Math.random().toString(36).slice(2, 14)

// ---

export interface Project {
  schemaVersion: 1
  id: ProjectId
  name: string
  bpm: number
  timeSignature: [number, number]
  sampleRate: 44100 | 48000
  tracks: Track[]
  patterns: Pattern[]
}

export interface Track {
  id: TrackId
  name: string
  color: string        // '#rrggbb'
  height: number       // px，默认 80
  isMuted: boolean
  isSolo: boolean
  clips: Clip[]
}

export interface Clip {
  id: ClipId
  patternId: PatternId
  startBeat: number
  durationBeats: number
  isMuted: boolean
}

export interface Pattern {
  id: PatternId
  name: string
  durationBeats: number
  notes: Note[]
}

export interface Note {
  id: string
  startBeat: number    // 相对 Pattern 起点
  durationBeats: number
  pitch: number        // 0-127
  velocity: number     // 0-127
}
```

### 操作函数（用于 undo/redo）

```typescript
// src/operations/index.ts
import { produce, Draft } from 'immer'
import type { Project, Track, Clip, Pattern, Note } from '../entities'

export type ProjectOp = (draft: Draft<Project>) => void

export const ops = {
  addTrack:      (track: Track):    ProjectOp => d => { d.tracks.push(track) },
  removeTrack:   (id: string):      ProjectOp => d => { d.tracks = d.tracks.filter(t => t.id !== id) },
  updateTrack:   (id: string, patch: Partial<Track>): ProjectOp =>
                   d => Object.assign(d.tracks.find(t => t.id === id)!, patch),

  addClip:       (trackId: string, clip: Clip): ProjectOp =>
                   d => d.tracks.find(t => t.id === trackId)!.clips.push(clip),
  removeClip:    (trackId: string, clipId: string): ProjectOp =>
                   d => { const t = d.tracks.find(t => t.id === trackId)!
                           t.clips = t.clips.filter(c => c.id !== clipId) },
  updateClip:    (trackId: string, clipId: string, patch: Partial<Clip>): ProjectOp =>
                   d => Object.assign(
                     d.tracks.find(t=>t.id===trackId)!.clips.find(c=>c.id===clipId)!, patch),

  addNote:       (patternId: string, note: Note): ProjectOp =>
                   d => d.patterns.find(p => p.id === patternId)!.notes.push(note),
  removeNote:    (patternId: string, noteId: string): ProjectOp =>
                   d => { const p = d.patterns.find(p=>p.id===patternId)!
                           p.notes = p.notes.filter(n=>n.id!==noteId) },
  updateNote:    (patternId: string, noteId: string, patch: Partial<Note>): ProjectOp =>
                   d => Object.assign(
                     d.patterns.find(p=>p.id===patternId)!.notes.find(n=>n.id===noteId)!, patch),
}

export function applyOp(project: Project, op: ProjectOp): Project {
  return produce(project, op)
}
```

### 序列化

```typescript
// src/serialization/index.ts
import type { Project } from '../entities'

export function serializeProject(p: Project): string {
  return JSON.stringify(p, null, 2)
}

export function deserializeProject(raw: string): Project {
  const data = JSON.parse(raw)
  if (!data.schemaVersion) throw new Error('Invalid project file')
  // MVP1 只有 v1，直接返回
  return data as Project
}
```

---

## `packages/store`

```bash
pnpm add zustand immer
```

### project-store

```typescript
// src/project-store.ts
import { create } from 'zustand'
import { applyOp, type ProjectOp, type Project } from '@daw/project-model'

interface HistoryEntry { op: ProjectOp; inverse: ProjectOp; desc: string }

interface ProjectStore {
  project: Project
  history: HistoryEntry[]
  historyIndex: number      // 指向当前状态，-1 = 初始
  dispatch: (entry: HistoryEntry) => void
  undo: () => void
  redo: () => void
  loadProject: (p: Project) => void
}

export const useProjectStore = create<ProjectStore>((set, get) => ({
  project: createDefaultProject(),
  history: [],
  historyIndex: -1,

  dispatch({ op, inverse, desc }) {
    const { project, history, historyIndex } = get()
    const next = applyOp(project, op)
    // 丢弃 redo 分支
    const trimmed = history.slice(0, historyIndex + 1)
    set({ project: next, history: [...trimmed, { op, inverse, desc }], historyIndex: historyIndex + 1 })
  },

  undo() {
    const { project, history, historyIndex } = get()
    if (historyIndex < 0) return
    const entry = history[historyIndex]
    set({ project: applyOp(project, entry.inverse), historyIndex: historyIndex - 1 })
  },

  redo() {
    const { project, history, historyIndex } = get()
    if (historyIndex >= history.length - 1) return
    const entry = history[historyIndex + 1]
    set({ project: applyOp(project, entry.op), historyIndex: historyIndex + 1 })
  },

  loadProject: (p) => set({ project: p, history: [], historyIndex: -1 }),
}))
```

### ui-store（只存 UI 状态）

```typescript
// src/ui-store.ts
import { create } from 'zustand'

interface UIStore {
  // Arrangement
  arrangementZoom: number      // px per beat，默认 40
  arrangementScrollX: number   // beats
  arrangementScrollY: number   // px
  selectedClipIds: Set<string>
  // Piano Roll
  openPatternId: string | null
  pianoRollZoom: number
  pianoRollScrollX: number
  // 视图切换
  centerTab: 'arrangement' | 'piano-roll'
  // setters
  set: (patch: Partial<UIStore>) => void
}

export const useUIStore = create<UIStore>((set) => ({
  arrangementZoom: 40,
  arrangementScrollX: 0,
  arrangementScrollY: 0,
  selectedClipIds: new Set(),
  openPatternId: null,
  pianoRollZoom: 60,
  pianoRollScrollX: 0,
  centerTab: 'arrangement',
  set: (patch) => set(patch),
}))
```

### transport-store

```typescript
// src/transport-store.ts
import { create } from 'zustand'

interface TransportStore {
  isPlaying: boolean
  playheadBeat: number
  bpm: number
  toggle: () => void
  stop: () => void
  setPlayhead: (beat: number) => void
  setBpm: (bpm: number) => void
}

export const useTransportStore = create<TransportStore>((set, get) => ({
  isPlaying: false,
  playheadBeat: 0,
  bpm: 120,
  toggle: () => set(s => ({ isPlaying: !s.isPlaying })),
  stop:   () => set({ isPlaying: false, playheadBeat: 0 }),
  setPlayhead: (beat) => set({ playheadBeat: beat }),
  setBpm: (bpm)  => set({ bpm }),
}))
```

---

## dispatch 辅助：自动计算 inverse

```typescript
// packages/store/src/dispatch-helpers.ts
import { ops } from '@daw/project-model'
import { useProjectStore } from './project-store'

/** 移动 Clip：自动生成 inverse */
export function moveClip(trackId: string, clipId: string, newStart: number) {
  const { project } = useProjectStore.getState()
  const track = project.tracks.find(t => t.id === trackId)!
  const oldStart = track.clips.find(c => c.id === clipId)!.startBeat
  useProjectStore.getState().dispatch({
    op:      ops.updateClip(trackId, clipId, { startBeat: newStart }),
    inverse: ops.updateClip(trackId, clipId, { startBeat: oldStart }),
    desc: 'Move Clip',
  })
}
```

每个图形操作都封装类似的 helper，UI 层只调用 helper，不直接构造 `op`/`inverse`。
