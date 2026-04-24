# 核心数据模型

所有实体定义在 `packages/project-model/src/entities/` 中，纯 TS，零外部依赖。

---

## 实体关系总览

```
Project
  ├── TempoMap
  ├── Track[]
  │     ├── Clip[]  ──────────────────────┐ (ref)
  │     ├── AutomationLane[]              │
  │     └── DeviceChain                  │
  │           └── Device[]               │
  │                 └── Parameter[]      │
  ├── Pattern[]  ◄─────────────────────── ┘
  │     ├── NoteSequence
  │     └── ref? → CodeFragment (LiveAST 关联)
  ├── CodeFragment[]
  │     └── LiveBlock[]
  ├── ParameterGraph
  │     ├── ModSource[]
  │     └── ModConnection[]
  └── RoutingGraph
        ├── RoutingNode[]
        └── AudioConnection[]
```

---

## 基础 ID 类型

```typescript
// packages/shared-types/src/ids.ts
type ProjectId    = string & { readonly __brand: 'ProjectId' }
type TrackId      = string & { readonly __brand: 'TrackId' }
type ClipId       = string & { readonly __brand: 'ClipId' }
type PatternId    = string & { readonly __brand: 'PatternId' }
type DeviceId     = string & { readonly __brand: 'DeviceId' }
type ParameterId  = string & { readonly __brand: 'ParameterId' }
type FragmentId   = string & { readonly __brand: 'FragmentId' }
type LiveBlockId  = string & { readonly __brand: 'LiveBlockId' }
type ModSourceId  = string & { readonly __brand: 'ModSourceId' }
type NodeId       = string & { readonly __brand: 'NodeId' }

// 统一 ID 生成（nanoid）
export function newId<T extends { __brand: string }>(): T {
  return nanoid(12) as T
}
```

---

## Project

```typescript
interface Project {
  id: ProjectId
  schemaVersion: number          // 序列化版本，用于迁移
  name: string
  createdAt: number              // Unix timestamp
  modifiedAt: number
  sampleRate: 44100 | 48000 | 88200 | 96000
  tempoMap: TempoMap
  timeSignature: [numerator: number, denominator: number]
  tracks: Map<TrackId, Track>
  patterns: Map<PatternId, Pattern>
  codeFragments: Map<FragmentId, CodeFragment>
  parameterGraph: ParameterGraph
  routingGraph: RoutingGraph
  masterBus: DeviceChain
  viewState: ProjectViewState    // 当前视图状态（缩放、滚动位置等）
}

interface ProjectViewState {
  arrangementScrollX: number     // beats
  arrangementScrollY: number     // px
  arrangementZoom: number        // pixels per beat
  pianoRollPatternId?: PatternId
}
```

---

## Track

```typescript
interface Track {
  id: TrackId
  kind: TrackKind
  name: string
  color: string                  // '#' hex
  clips: Clip[]                  // 按 startBeat 排序
  automationLanes: AutomationLane[]
  deviceChain: DeviceChain
  height: number                 // px（编排器中的行高）
  isMuted: boolean
  isSolo: boolean
  isArmed: boolean               // 录音准备
  routingNodeId: NodeId          // 在 RoutingGraph 中的节点引用
}

type TrackKind =
  | 'instrument'   // MIDI → 设备链 → 音频输出
  | 'audio'        // 音频文件/录音
  | 'midi-bus'     // 纯 MIDI 路由
  | 'return'       // 效果返回轨
  | 'group'        // 分组轨（子混音）
```

---

## Pattern（核心复用单元）

```typescript
interface Pattern {
  id: PatternId
  name: string
  color: string
  durationBeats: number           // Pattern 内部总时长
  noteSequence: Note[]            // Piano Roll 数据，按 startBeat 排序
  // Livecoding 关联
  codeFragmentId?: FragmentId
  liveBlockId?: LiveBlockId
  sourceOfTruth: 'notes' | 'code' // 决定双向同步方向
}

interface Note {
  id: string                      // Note 内部 ID（用于 diff）
  startBeat: number               // 相对 Pattern 起点
  durationBeats: number
  pitch: number                   // MIDI 0-127
  velocity: number                // 0-127
  probability: number             // 0.0-1.0，Livecoding 场景常用
  microTimingOffset: number       // beats，用于人性化处理
}
```

**`sourceOfTruth` 的含义：**
- `'notes'`：用户在 Piano Roll 手动编辑，代码视图显示自动生成的 DSL 文本（可编辑）
- `'code'`：代码是主导，Piano Roll 为只读预览；用户修改 Piano Roll 时弹出确认"转换为 notes 模式"

---

## Clip

```typescript
interface Clip {
  id: ClipId
  patternId: PatternId            // 引用 Pattern（多 Clip 可共享同一 Pattern）
  startBeat: number               // 在编排器中的绝对位置
  durationBeats: number           // 显示长度（可截断 Pattern）
  loop: ClipLoop | null
  pitchOffset: number             // 整体移调（半音数）
  gainDb: number
  isMuted: boolean
  fadeInBeats: number
  fadeOutBeats: number
}

interface ClipLoop {
  enabled: boolean
  loopStartBeat: number           // Pattern 内的循环起点（相对 Pattern）
  loopEndBeat: number             // Pattern 内的循环终点
}
```

> Clip 是实例，Pattern 是模板。修改 Pattern（如改变一个 note）会影响所有引用该 Pattern 的 Clip，除非用户选择"解除关联"（将 Pattern 复制为新 Pattern）。

---

## Device & Parameter

```typescript
interface DeviceChain {
  devices: Device[]               // 有序，信号从前到后流动
}

interface Device {
  id: DeviceId
  kind: DeviceKind
  pluginId: string               // 内置设备用命名字符串，如 'builtin:simple-synth'
  name: string
  isEnabled: boolean
  parameters: Map<ParameterId, Parameter>
  presetBlob?: Uint8Array        // 插件自有序列化数据（MVP3）
  windowState: 'open' | 'closed'
}

type DeviceKind =
  | 'builtin-synth'
  | 'builtin-fx'
  | 'vst3'                       // MVP3
  | 'clap'                       // MVP3

interface Parameter {
  id: ParameterId
  name: string
  value: number                  // normalized 0.0-1.0
  defaultValue: number
  displayMin: number             // 用于 UI 映射到实际数值
  displayMax: number
  unit: string                   // 'Hz' / 'dB' / '%' / ''
  isBipolar: boolean
  automatable: boolean
}
```

---

## AutomationLane

```typescript
interface AutomationLane {
  id: string
  targetDeviceId: DeviceId
  targetParameterId: ParameterId
  isEnabled: boolean
  curve: AutomationCurve
}

interface AutomationCurve {
  points: AutomationPoint[]      // 按 beat 排序
}

interface AutomationPoint {
  beat: number                   // 工程绝对 beat
  value: number                  // normalized 0.0-1.0
  interpolation: 'linear' | 'step' | 'bezier'
  bezierControl?: {
    inTangent: [number, number]  // [Δbeat, Δvalue]
    outTangent: [number, number]
  }
}
```

---

## CodeFragment & LiveBlock

详细设计见 [05-livecoding-sync.md](05-livecoding-sync.md)。

```typescript
interface CodeFragment {
  id: FragmentId
  name: string
  language: 'strudel' | 'dsl' | 'lua' | 'python'
  source: string                  // 完整代码文本
  liveBlocks: LiveBlock[]
  compiledIR?: LiveIR             // 编译结果缓存，不持久化
  bindings: VariableBinding[]     // 变量 → Parameter 绑定
}

interface LiveBlock {
  id: LiveBlockId
  fragmentId: FragmentId
  rangeStart: [line: number, col: number]   // Monaco 行列（1-based）
  rangeEnd:   [line: number, col: number]
  associatedPatternId?: PatternId
  exportedVariables: string[]
  isStructured: boolean           // true = LiveAST 可双向同步
}
```

---

## ParameterGraph

```typescript
interface ParameterGraph {
  sources: Map<ModSourceId, ModSource>
  connections: ModConnection[]
}

type ModSource =
  | { id: ModSourceId; kind: 'lfo';           parameters: LFOParams }
  | { id: ModSourceId; kind: 'macro';         value: number; name: string }
  | { id: ModSourceId; kind: 'midi-cc';       channel: number; cc: number }
  | { id: ModSourceId; kind: 'code-variable'; fragmentId: FragmentId; varName: string }

interface ModConnection {
  id: string
  sourceId: ModSourceId
  targetDeviceId: DeviceId
  targetParameterId: ParameterId
  amount: number                  // -1.0 to 1.0
  isEnabled: boolean
}
```

---

## RoutingGraph

```typescript
interface RoutingGraph {
  nodes: Map<NodeId, RoutingNode>
  connections: AudioConnection[]
}

type RoutingNode =
  | { kind: 'track';        id: NodeId; trackId: TrackId }
  | { kind: 'master-bus';   id: NodeId }
  | { kind: 'return-bus';   id: NodeId; name: string }
  | { kind: 'hw-output';    id: NodeId; channelPair: [number, number] }

interface AudioConnection {
  id: string
  fromNodeId: NodeId; fromChannel: number
  toNodeId:   NodeId; toChannel:   number
  gainDb: number
}
```
